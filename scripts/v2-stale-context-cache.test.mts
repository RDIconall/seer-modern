/**
 * Safety facts for a mailbox are cached in process memory for sixty seconds.
 * A read that starts after the user pins a sender, files a matter, records a
 * placement, or updates guidance must see those rows. These tests fail while
 * the cache keeps serving the previous packet.
 *
 * Untested writers that share the same cache entry:
 * - historical placement rows rebuilt from done archive/trash outbox commands
 *   (the explicit user-correction placement is covered)
 * - teachSender "always_delete" / "never_delete", which only store an event
 *   the reader never loads
 */
import assert from "node:assert/strict";
import { startTestDb } from "./v2-testdb.mts";
import { upsertUser, upsertAccount } from "../src/lib/v2/db/accounts.ts";
import { applyPreservedIntent } from "../src/lib/v2/db/intent.ts";
import { seedPeople } from "../src/lib/v2/db/seed-relationships.ts";
import { executeCommand } from "../src/lib/v2/commands/execute.ts";
import { asConversationId, type AccountId } from "../src/lib/v2/db/types.ts";
import { readBatch } from "../src/lib/v2/intelligence/read-batch.ts";
import type { ReaderModel, ReaderModelInput } from "../src/lib/v2/intelligence/reader.ts";
import { currentDecision } from "../src/lib/v2/intelligence/repository.ts";
import type { ReadResult } from "../src/lib/v2/intelligence/schema.ts";
import { buildInboxView } from "../src/lib/v2/view/build.ts";
import { sweepCommands } from "../src/components/v2/triage-select.ts";
import { groupInbox } from "../src/components/v3/inbox-groups.ts";
import { planBulk } from "../src/components/v3/bulk-plan.ts";
import { getMailboxView } from "../src/lib/v3/mailbox/repository.ts";

const disposable: ReadResult = {
  home: "delete",
  summary: "Product digest",
  rationale: "No action requested",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [],
  evidence: [],
};

const promote: ReadResult = {
  home: "matter",
  summary: "Collection plan follow-up",
  rationale: "Looks like ongoing work",
  owner: "team",
  ask: "Review the collection plan",
  obligation: false,
  matterRef: "Vendor collection plan",
  yields: [],
  evidence: [],
};

function modelReturning(result: ReadResult, seen: ReaderModelInput[] = []): ReaderModel {
  return async (input) => {
    seen.push(input);
    return result;
  };
}

async function desk(email: string): Promise<AccountId> {
  const userId = await upsertUser(email);
  return upsertAccount({ userId, provider: "google", email });
}

async function insertInbox(
  pool: import("pg").Pool,
  accountId: AccountId,
  providerId: string,
  from: string,
  subject: string,
  body: string,
  to: string,
): Promise<string> {
  const created = await pool.query<{ id: string }>(
    `insert into seer.conversations
       (account_id, provider_conversation_id, subject, folders, last_message_at, is_unread)
     values ($1, $2, $3, array['inbox'], now(), true)
     returning id`,
    [accountId, providerId, subject],
  );
  await pool.query(
    `insert into seer.messages
       (account_id, conversation_id, provider_message_id, from_email, to_emails,
        sent_at, body_text, snippet, is_unread, is_outgoing)
     values ($1, $2, $3, $4, $5::text[], now(), $6, $7, true, false)`,
    [
      accountId,
      created.rows[0].id,
      `${providerId}-m`,
      from,
      [to],
      body,
      body.slice(0, 80),
    ],
  );
  return created.rows[0].id;
}

/** Fill this mailbox's context cache from the rows that exist right now. */
async function warm(
  pool: import("pg").Pool,
  accountId: AccountId,
  email: string,
): Promise<void> {
  await insertInbox(
    pool,
    accountId,
    `warm-${email}`,
    "updates@unrelated.example",
    "Weekly digest",
    "Weekly product digest. No action required.",
    email,
  );
  const filled = await readBatch(accountId, email, modelReturning(disposable), {
    limit: 20,
    concurrency: 1,
  });
  assert.equal(filled.decided, 1, `${email} warmup read did not cache a packet`);
}

const db = await startTestDb();
const failures: string[] = [];

async function check(name: string, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

try {
  await check("cold cache still applies a pin", async () => {
    const email = "cold-pin@desk.test";
    const accountId = await desk(email);
    const sender = "updates@kept.example";
    const pinned = await executeCommand(
      { accountId },
      { type: "teachSender", email: sender, instruction: "vip" },
      "cold-pin",
    );
    assert.equal(pinned.ok, true);
    const id = await insertInbox(
      db.pool,
      accountId,
      "cold-mail",
      sender,
      "Weekly digest",
      "Weekly product digest. No action required.",
      email,
    );
    const read = await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    assert.equal(read.decided, 1);
    const decision = await currentDecision(accountId, asConversationId(id));
    assert.equal(decision?.home, "record");
    assert.ok(decision?.vetoReasons.includes("known_sender"));
  });

  async function assertKept(
    accountId: AccountId,
    id: string,
    veto: string,
  ): Promise<void> {
    const decision = await currentDecision(accountId, asConversationId(id));
    const triage = await getMailboxView(accountId, "inbox", 50, undefined, "triage");
    const group = groupInbox(triage.rows).find((item) =>
      item.rows.some((row) => row.conversationId === id),
    );
    const view = await buildInboxView(accountId, "google");
    const offered = view.safeToDelete.filter((row) => row.conversationId === id);
    if (group?.verb === "delete") {
      const plan = planBulk([group], new Set([group.key]));
      for (const command of plan.commands) {
        const swept = await executeCommand({ accountId }, command, `bulk-${id}`);
        assert.equal(swept.ok, true, swept.error);
      }
    } else if (offered.length > 0) {
      for (const item of sweepCommands(offered, new Set([id]), "trash")) {
        const swept = await executeCommand({ accountId }, item.command, `sweep-${id}`);
        assert.equal(swept.ok, true, swept.error);
      }
    }
    const folders = await db.pool.query<{ folders: string[] }>(
      "select folders from seer.conversations where id = $1",
      [id],
    );
    assert.equal(
      decision?.home,
      "record",
      `home=${decision?.home} veto=${(decision?.vetoReasons ?? []).join(",")} verb=${group?.verb ?? "missing"} offered=${offered.length} folders=${(folders.rows[0]?.folders ?? []).join(",")}`,
    );
    assert.ok(
      decision?.vetoReasons.includes(veto),
      `missing ${veto} in ${(decision?.vetoReasons ?? []).join(",")}`,
    );
    assert.equal(
      (folders.rows[0]?.folders ?? []).includes("trash"),
      false,
      "delete sweep removed mail the new instruction should have kept",
    );
  }

  await check("pin is visible to the next read and blocks a delete sweep", async () => {
    const email = "pin-sweep@desk.test";
    const sender = "updates@pinned.example";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    const taught = await executeCommand(
      { accountId },
      { type: "teachSender", email: sender, instruction: "vip" },
      "pin-sweep",
    );
    assert.equal(taught.ok, true, taught.error ?? "pin was not stored");
    const stored = await db.pool.query<{ tier: string; vip: boolean }>(
      "select tier, vip from seer.people where account_id = $1 and email = $2",
      [accountId, sender],
    );
    assert.equal(stored.rows[0]?.vip, true, "pin did not land in seer.people");
    const seen: ReaderModelInput[] = [];
    const id = await insertInbox(
      db.pool,
      accountId,
      "pinned-mail",
      sender,
      "Weekly digest",
      "Weekly product digest. No action required.",
      email,
    );
    const read = await readBatch(accountId, email, modelReturning(disposable, seen), {
      limit: 20,
      concurrency: 1,
    });
    assert.equal(read.decided, 1, "pinned sender's message was not read");
    const input = seen.find((item) => String(item.conversationId) === id);
    await assertKept(accountId, id, "known_sender");
    assert.equal(
      input?.routingFacts.senderIsKnown,
      true,
      "read after the pin still treated the sender as unknown",
    );
  });

  await check("saved contact seeded after the cache fill blocks delete", async () => {
    const email = "seed-known@desk.test";
    const sender = "partner@clinic.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    await seedPeople(accountId, [{ email: sender, tier: "known", vip: false }]);
    const id = await insertInbox(
      db.pool,
      accountId,
      "seed-mail",
      sender,
      "Weekly digest",
      "Weekly product digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    await assertKept(accountId, id, "known_sender");
  });

  await check("preserved VIP pin blocks delete on the next read", async () => {
    const email = "preserved-vip@desk.test";
    const sender = "boss@fund.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    await applyPreservedIntent(accountId, {
      vips: [{ email: sender, name: "Boss" }],
      corrections: [],
      senderTeachings: [],
      interests: [],
      manualMatters: [],
      closures: [],
    });
    const id = await insertInbox(
      db.pool,
      accountId,
      "vip-mail",
      sender,
      "Weekly digest",
      "Weekly product digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    await assertKept(accountId, id, "known_sender");
  });

  await check("user-named matter blocks delete of a matching message", async () => {
    const email = "user-matter@desk.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    const prior = await insertInbox(
      db.pool,
      accountId,
      "matter-prior",
      "updates@lab.test",
      "Unrelated notice",
      "Status digest. No action required.",
      email,
    );
    const filed = await executeCommand(
      { accountId },
      {
        type: "correctConversation",
        conversationId: prior,
        home: "matter",
        createMatter: true,
        matterTitle: "Portal sample calendar",
      },
      "user-matter",
    );
    assert.equal(filed.ok, true, filed.error);
    const id = await insertInbox(
      db.pool,
      accountId,
      "matter-next",
      "updates@other.test",
      "Portal sample calendar",
      "Status digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    await assertKept(accountId, id, "live_matter");
  });

  await check("matter created by an earlier read blocks a later delete", async () => {
    const email = "reader-matter@desk.test";
    const sender = "partner@study.test";
    const accountId = await desk(email);
    await seedPeople(accountId, [{ email: sender, tier: "known" }]);
    await warm(db.pool, accountId, email);
    const first = await insertInbox(
      db.pool,
      accountId,
      "code-first",
      sender,
      "RCD2904 collection plan",
      "Please review the RCD2904 collection plan.",
      email,
    );
    const opened = await readBatch(accountId, email, modelReturning(promote), {
      limit: 20,
      concurrency: 1,
    });
    assert.equal(opened.decided, 1);
    const created = await currentDecision(accountId, asConversationId(first));
    assert.equal(created?.home, "matter");
    const id = await insertInbox(
      db.pool,
      accountId,
      "code-next",
      "updates@portal.test",
      "RCD2904 status",
      "Automated status for RCD2904. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    await assertKept(accountId, id, "live_matter");
  });

  await check("preserved manual matter blocks delete of a matching message", async () => {
    const email = "manual-matter@desk.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    await applyPreservedIntent(accountId, {
      vips: [],
      corrections: [],
      senderTeachings: [],
      interests: [],
      manualMatters: [{ title: "Vendor sample portal", conversationProviderIds: [] }],
      closures: [],
    });
    const id = await insertInbox(
      db.pool,
      accountId,
      "manual-next",
      "updates@vendor.test",
      "Vendor sample portal",
      "Status digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable), {
      limit: 20,
      concurrency: 1,
    });
    await assertKept(accountId, id, "live_matter");
  });

  await check("triage placement is visible to the next read", async () => {
    const email = "triage-place@desk.test";
    const sender = "partner@placed.test";
    const accountId = await desk(email);
    await seedPeople(accountId, [{ email: sender, tier: "known" }]);
    await warm(db.pool, accountId, email);
    const prior = await insertInbox(
      db.pool,
      accountId,
      "placed-prior",
      sender,
      "Old thread",
      "Weekly product digest. No action required.",
      email,
    );
    const placed = await executeCommand(
      { accountId },
      { type: "triageConversation", conversationId: prior, destination: "archive" },
      "triage-place",
    );
    assert.equal(placed.ok, true, placed.error);
    const seen: ReaderModelInput[] = [];
    const id = await insertInbox(
      db.pool,
      accountId,
      "placed-next",
      sender,
      "New thread",
      "Weekly product digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(promote, seen), {
      limit: 20,
      concurrency: 1,
    });
    const input = seen.find((item) => String(item.conversationId) === id);
    assert.match(input?.contextText ?? "", /archive\/delete/);
    const decision = await currentDecision(accountId, asConversationId(id));
    assert.equal(decision?.home, "record");
    assert.ok(decision?.vetoReasons.includes("prior_triage_rejection"));
  });

  await check("conversation correction placement is visible to the next read", async () => {
    const email = "correct-place@desk.test";
    const sender = "partner@corrected.test";
    const accountId = await desk(email);
    await seedPeople(accountId, [{ email: sender, tier: "known" }]);
    await warm(db.pool, accountId, email);
    const prior = await insertInbox(
      db.pool,
      accountId,
      "correct-prior",
      sender,
      "Old thread",
      "Weekly product digest. No action required.",
      email,
    );
    const placed = await executeCommand(
      { accountId },
      { type: "correctConversation", conversationId: prior, home: "record", note: "Keep this sender in archive" },
      "correct-place",
    );
    assert.equal(placed.ok, true, placed.error);
    const { id, seen } = await (async () => {
      const seen: ReaderModelInput[] = [];
      const id = await insertInbox(
        db.pool,
        accountId,
        "correct-next",
        sender,
        "New thread",
        "Weekly product digest. No action required.",
        email,
      );
      await readBatch(accountId, email, modelReturning(promote, seen), {
        limit: 20,
        concurrency: 1,
      });
      return { id, seen };
    })();
    const input = seen.find((item) => String(item.conversationId) === id);
    assert.match(input?.contextText ?? "", /archive\/delete/);
    const decision = await currentDecision(accountId, asConversationId(id));
    assert.equal(decision?.home, "record");
    assert.ok(decision?.vetoReasons.includes("prior_triage_rejection"));
  });

  await check("operating guidance reaches the next read", async () => {
    const email = "guidance@desk.test";
    const phrase = "Family logistics are matters.";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    const applied = await executeCommand(
      { accountId },
      {
        type: "applyOperatingModel",
        functions: ["Studies"],
        topics: ["Samples"],
        guidance: phrase,
      },
      "guidance",
    );
    assert.equal(applied.ok, true, applied.error);
    const { seen, id } = await (async () => {
      const seen: ReaderModelInput[] = [];
      const id = await insertInbox(
        db.pool,
        accountId,
        "guidance-mail",
        "updates@notes.test",
        "Weekly digest",
        "Weekly product digest. No action required.",
        email,
      );
      await readBatch(accountId, email, modelReturning(disposable, seen), {
        limit: 20,
        concurrency: 1,
      });
      return { seen, id };
    })();
    const input = seen.find((item) => String(item.conversationId) === id);
    assert.match(input?.contextText ?? "", /Family logistics are matters/);
  });

  await check("mailbox style reaches the next read", async () => {
    const email = "style@desk.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    const confirmed = await executeCommand(
      { accountId },
      {
        type: "confirmMailboxStyle",
        clearHabit: "leave",
        importanceCues: ["unread"],
        matterBar: "high",
      },
      "style",
    );
    assert.equal(confirmed.ok, true, confirmed.error);
    const seen: ReaderModelInput[] = [];
    const id = await insertInbox(
      db.pool,
      accountId,
      "style-mail",
      "updates@notes.test",
      "Weekly digest",
      "Weekly product digest. No action required.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable, seen), {
      limit: 20,
      concurrency: 1,
    });
    const input = seen.find((item) => String(item.conversationId) === id);
    assert.match(input?.contextText ?? "", /leave mail in the Inbox folder/);
  });

  await check("explicit interest reaches the next read", async () => {
    const email = "interest@desk.test";
    const accountId = await desk(email);
    await warm(db.pool, accountId, email);
    await applyPreservedIntent(accountId, {
      vips: [],
      corrections: [],
      senderTeachings: [],
      interests: [{ topic: "stainless corrosion" }],
      manualMatters: [],
      closures: [],
    });
    const seen: ReaderModelInput[] = [];
    const id = await insertInbox(
      db.pool,
      accountId,
      "interest-mail",
      "updates@notes.test",
      "Lab note",
      "Notes on stainless corrosion in lab water.",
      email,
    );
    await readBatch(accountId, email, modelReturning(disposable, seen), {
      limit: 20,
      concurrency: 1,
    });
    const input = seen.find((item) => String(item.conversationId) === id);
    assert.match(input?.contextText ?? "", /stainless corrosion/);
  });

  if (failures.length > 0) {
    throw new Error(`\n${failures.join("\n")}`);
  }
  console.log("v2-stale-context-cache: OK");
} finally {
  await db.stop();
}
