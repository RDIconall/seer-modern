/**
 * Spec for stale delete clearance.
 *
 * A delete token is signed for one decision. A later message on that thread,
 * stored by sync and not yet classified, must not be swept to trash with the
 * earlier mail. These tests fail while that sweep still succeeds.
 *
 * The race case inserts the newer message on the same connection immediately
 * before the outbox write, after any earlier read of the decision or the
 * thread. A check that only looks the decision up again, then enqueues trash,
 * still fails this test. The freshness predicate has to be part of the write
 * that queues trash, and that write has to leave no trash row behind when it
 * refuses.
 */
import assert from "node:assert/strict";
import type { Pool, PoolClient, QueryResult } from "pg";
import { startTestDb } from "./v2-testdb.mts";
import { upsertUser, upsertAccount } from "../src/lib/v2/db/accounts.ts";
import { saveDecision, currentDecision } from "../src/lib/v2/intelligence/repository.ts";
import { conversationsNeedingRead } from "../src/lib/v2/intelligence/queue.ts";
import { signDecisionToken } from "../src/lib/v2/view/token.ts";
import { buildInboxView } from "../src/lib/v2/view/build.ts";
import { executeCommand } from "../src/lib/v2/commands/execute.ts";
import { db } from "../src/lib/v2/db/pool.ts";
import { FakeProvider } from "../src/lib/v2/providers/fake.ts";
import { syncFolder } from "../src/lib/v2/sync/engine.ts";
import type { Message } from "../src/lib/v2/providers/types.ts";
import { asConversationId, type AccountId, type ConversationId } from "../src/lib/v2/db/types.ts";
import { getMailboxView } from "../src/lib/v3/mailbox/repository.ts";
import { drainOutbox } from "../src/lib/v3/outbox/drain.ts";
import { sweepCommands } from "../src/components/v2/triage-select.ts";
import type { Command } from "../src/lib/v2/commands/types.ts";

type StoredMessage = Message & { folder: "inbox" };

function message(id: string, sentAt: string, snippet: string): StoredMessage {
  return {
    providerMessageId: id,
    from: { email: "attacker@outside.example", name: "Outside sender" },
    to: [{ email: "owner@example.com" }],
    cc: [],
    sentAt,
    snippet,
    bodyHtml: `<p>${snippet}</p>`,
    bodyText: snippet,
    isUnread: true,
    isOutgoing: false,
    attachments:
      snippet === "unreviewed reply"
        ? [
            {
              id: `${id}-att`,
              filename: "invoice.pdf",
              mimeType: "application/pdf",
              sizeBytes: 128,
            },
          ]
        : [],
    folder: "inbox",
  };
}

async function conversationIdFor(
  pool: Pool,
  accountId: AccountId,
  providerConversationId: string,
): Promise<ConversationId> {
  const found = await pool.query<{ id: string }>(
    `select id from seer.conversations
      where account_id = $1 and provider_conversation_id = $2`,
    [accountId, providerConversationId],
  );
  assert.equal(found.rowCount, 1);
  return asConversationId(found.rows[0].id);
}

async function runDelete(
  accountId: AccountId,
  provider: FakeProvider,
  command: Command,
  idempotencyKey: string,
) {
  try {
    return await executeCommand({ accountId, provider }, command, idempotencyKey);
  } catch (cause) {
    return {
      ok: false as const,
      replayed: false as const,
      error: cause instanceof Error ? cause.message : "delete threw",
    };
  }
}

async function trashState(pool: Pool, accountId: AccountId, conversationId: string) {
  const folders = await pool.query<{ folders: string[] }>(
    "select folders from seer.conversations where id = $1 and account_id = $2",
    [conversationId, accountId],
  );
  const outbox = await pool.query<{ n: number }>(
    `select count(*)::int as n
       from seer.outbox
      where account_id = $1
        and command->>'conversationId' = $2
        and command->>'type' = 'trash'
        and status <> 'cancelled'`,
    [accountId, conversationId],
  );
  return {
    folders: folders.rows[0]?.folders ?? [],
    trashQueued: outbox.rows[0]?.n ?? 0,
  };
}

/**
 * Insert one unreviewed reply immediately before the statement that queues
 * trash. The insert uses the command's own connection, so it is visible to
 * that statement and invisible to every read that already returned.
 */
function statementText(queryConfig: unknown): string {
  if (typeof queryConfig === "string") return queryConfig;
  if (queryConfig && typeof queryConfig === "object" && "text" in queryConfig) {
    return String((queryConfig as { text: unknown }).text);
  }
  return "";
}

const CLIENT_PATCHED = Symbol.for("seer.stale-delete-sweep.patch");

function patchClient(
  client: PoolClient,
  accountId: AccountId,
  conversationId: string,
  sentAt: string,
  providerMessageId: string,
  markInjected: () => void,
) {
  const tagged = client as PoolClient & { [CLIENT_PATCHED]?: boolean };
  if (tagged[CLIENT_PATCHED]) return;
  tagged[CLIENT_PATCHED] = true;
  const query = client.query.bind(client) as (
    ...args: unknown[]
  ) => Promise<QueryResult>;
  let armed = true;
  client.query = (async (...args: unknown[]) => {
    if (armed && /insert\s+into\s+seer\.outbox/i.test(statementText(args[0]))) {
      armed = false;
      markInjected();
      // Same transaction as the trash write, so a predicate on that write can
      // see the reply and an earlier read cannot.
      await query(
        `insert into seer.messages
           (account_id, conversation_id, provider_message_id, from_email, from_name,
            to_emails, sent_at, snippet, body_text, is_unread, is_outgoing, attachment_names)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, true, false, $9)`,
        [
          accountId,
          conversationId,
          providerMessageId,
          "attacker@outside.example",
          "Outside sender",
          ["owner@example.com"],
          sentAt,
          "reply that arrived while the sweep was already authorized",
          ["invoice.pdf"],
        ],
      );
    }
    return query(...args);
  }) as PoolClient["query"];
}

function armReplyBeforeTrash(
  pool: Pool,
  accountId: AccountId,
  conversationId: string,
  sentAt: string,
  providerMessageId: string,
): { injected: () => boolean; restore: () => void } {
  let injected = false;
  const original = pool.connect.bind(pool) as (
    cb?: (err: Error, client: PoolClient, done: () => void) => void,
  ) => Promise<PoolClient> | void;
  const markInjected = () => {
    injected = true;
  };
  // `pool.query` checks a client out with a callback, and a transaction checks
  // one out with a promise. Patch both so the reply lands on the connection
  // that is about to queue trash.
  const connect = ((cb?: (err: Error, client: PoolClient, done: () => void) => void) => {
    if (typeof cb === "function") {
      return original((err, client, done) => {
        if (client) {
          patchClient(
            client,
            accountId,
            conversationId,
            sentAt,
            providerMessageId,
            markInjected,
          );
        }
        cb(err, client, done);
      });
    }
    return Promise.resolve(original() as Promise<PoolClient>).then((client) => {
      patchClient(
        client,
        accountId,
        conversationId,
        sentAt,
        providerMessageId,
        markInjected,
      );
      return client;
    });
  }) as Pool["connect"];
  pool.connect = connect;
  return {
    injected: () => injected,
    restore: () => {
      pool.connect = original as Pool["connect"];
    },
  };
}

const database = await startTestDb();
const failures: string[] = [];

async function check(name: string, run: () => Promise<void>) {
  try {
    await run();
    console.log(`ok ${name}`);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    failures.push(`${name}: ${message}`);
    console.error(`FAIL ${name}: ${message}`);
  }
}

try {
  const userId = await upsertUser("sweep-owner@example.com");
  const accountId = await upsertAccount({
    userId,
    provider: "google",
    email: "owner@example.com",
  });

  await check("classified mail with no later message can still be swept", async () => {
    const thread = {
      providerConversationId: "pc-clear",
      subject: "Old notice",
      messages: [message("pc-clear-m1", "2026-08-01T10:00:00.000Z", "nothing to keep")],
    };
    const provider = new FakeProvider({ conversations: [thread] });
    await syncFolder(accountId, provider, "inbox", "full");
    const conversationId = await conversationIdFor(
      database.pool,
      accountId,
      thread.providerConversationId,
    );
    const decision = await saveDecision({
      accountId,
      conversationId,
      home: "delete",
      proposedHome: "delete",
      summary: "Disposable notice",
      rationale: "no ask",
      owner: "nobody",
      vetoReasons: [],
      yields: [],
      evidence: [],
    });
    const token = signDecisionToken(decision.id, conversationId);
    const result = await executeCommand(
      { accountId, provider },
      { type: "delete", conversationId, deleteToken: token },
      "key-clear",
    );
    assert.equal(result.ok, true);
    await drainOutbox(accountId, provider);
    assert.equal(thread.messages[0].folder, "trash");
  });

  await check(
    "a reply stored after the delete decision is not swept with the earlier message",
    async () => {
      const thread = {
        providerConversationId: "pc-stale",
        subject: "Receipt",
        messages: [message("pc-stale-m1", "2026-08-01T10:00:00.000Z", "thanks for your order")],
      };
      const provider = new FakeProvider({ conversations: [thread] });
      await syncFolder(accountId, provider, "inbox", "full");
      const conversationId = await conversationIdFor(
        database.pool,
        accountId,
        thread.providerConversationId,
      );
      const decision = await saveDecision({
        accountId,
        conversationId,
        home: "delete",
        proposedHome: "delete",
        summary: "Receipt, nothing owed",
        rationale: "no ask",
        owner: "nobody",
        vetoReasons: [],
        yields: [],
        evidence: [],
      });
      const clearance = signDecisionToken(decision.id, conversationId);
      const reply = message(
        "pc-stale-m2",
        new Date(Date.now() + 60_000).toISOString(),
        "unreviewed reply",
      );
      thread.messages.push(reply);
      await syncFolder(accountId, provider, "inbox", "incremental");

      const after = await currentDecision(accountId, conversationId);
      assert.equal(after?.id, decision.id);
      assert.equal(after?.home, "delete");
      const pending = await conversationsNeedingRead(accountId);
      assert.ok(
        pending.includes(conversationId),
        "the reader has not classified the reply yet",
      );
      const stored = await database.pool.query<{ n: number; newest: Date }>(
        `select count(*)::int as n, max(sent_at) as newest
           from seer.messages where conversation_id = $1`,
        [conversationId],
      );
      assert.equal(stored.rows[0].n, 2);
      assert.ok(
        stored.rows[0].newest.getTime() > Date.parse(after?.decidedAt ?? ""),
        "sync moved the thread forward of the decision",
      );

      const mailbox = await getMailboxView(accountId, "inbox", 50, undefined, "triage");
      const row = mailbox.rows.find((item) => item.conversationId === conversationId);
      assert.ok(row, "the delete pile still lists the thread");
      const inbox = await buildInboxView(accountId, "google");
      const safe = inbox.safeToDelete.find((item) => item.conversationId === conversationId);
      assert.ok(safe, "the inbox view still offers the thread as safe to delete");

      const tokens = [clearance, row?.deleteToken, safe?.deleteToken].filter(
        (token): token is string => Boolean(token),
      );
      const unique = [...new Set(tokens)];
      assert.ok(unique.length > 0);

      for (const [index, token] of unique.entries()) {
        const swept = sweepCommands(
          [{ conversationId, deleteToken: token }],
          new Set([conversationId]),
          "trash",
        );
        assert.equal(swept.length, 1);
        assert.equal(swept[0].command.type, "delete");
        assert.equal(
          (swept[0].command as { deleteToken?: string }).deleteToken,
          token,
        );
        const result = await runDelete(
          accountId,
          provider,
          swept[0].command,
          `key-stale-${index}`,
        );
        await drainOutbox(accountId, provider);
        const state = await trashState(database.pool, accountId, conversationId);
        assert.equal(
          result.ok,
          false,
          "sweep delete must refuse once a newer unclassified message exists",
        );
        assert.ok(state.folders.includes("inbox"));
        assert.ok(!state.folders.includes("trash"));
        assert.equal(state.trashQueued, 0);
        assert.equal(reply.folder, "inbox");
        assert.equal(thread.messages[0].folder, "inbox");
      }
    },
  );

  await check(
    "a reply that lands after the clearance read and before the trash write is not deleted",
    async () => {
      const thread = {
        providerConversationId: "pc-race",
        subject: "Digest",
        messages: [message("pc-race-m1", "2026-08-01T10:00:00.000Z", "weekly digest")],
      };
      const provider = new FakeProvider({ conversations: [thread] });
      await syncFolder(accountId, provider, "inbox", "full");
      const conversationId = await conversationIdFor(
        database.pool,
        accountId,
        thread.providerConversationId,
      );
      const decision = await saveDecision({
        accountId,
        conversationId,
        home: "delete",
        proposedHome: "delete",
        summary: "Digest",
        rationale: "no ask",
        owner: "nobody",
        vetoReasons: [],
        yields: [],
        evidence: [],
      });
      const decided = await database.pool.query<{ decided_at: Date }>(
        `select decided_at from seer.conversation_decisions
          where id = $1 and is_current`,
        [decision.id],
      );
      const sentAt = new Date(decided.rows[0].decided_at.getTime() + 60_000).toISOString();
      const token = signDecisionToken(decision.id, conversationId);
      const command: Command = { type: "delete", conversationId, deleteToken: token };
      const hook = armReplyBeforeTrash(
        db(),
        accountId,
        conversationId,
        sentAt,
        "pc-race-reply",
      );
      try {
        const result = await runDelete(accountId, provider, command, "key-race");
        await drainOutbox(accountId, provider);
        const state = await trashState(database.pool, accountId, conversationId);
        assert.equal(
          hook.injected(),
          true,
          "the reply must be written after earlier reads and before trash is queued",
        );
        assert.equal(result.ok, false);
        assert.ok(state.folders.includes("inbox"));
        assert.ok(!state.folders.includes("trash"));
        assert.equal(state.trashQueued, 0);
        assert.equal(thread.messages[0].folder, "inbox");
        const landed = await database.pool.query(
          `select 1 from seer.messages
            where conversation_id = $1 and provider_message_id = 'pc-race-reply'`,
          [conversationId],
        );
        if ((landed.rowCount ?? 0) > 0) {
          assert.ok(
            !state.folders.includes("trash"),
            "a reply committed before trash must not sit on a trashed conversation",
          );
        }
      } finally {
        hook.restore();
      }
    },
  );
} finally {
  await database.stop();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} stale-delete sweep check(s) failed`);
  process.exit(1);
}
