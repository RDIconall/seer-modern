/**
 * Spec: a personal letter that greets the mailbox owner stays off the
 * safe-to-delete pile, including when the salutation is past the first 400
 * characters or is not the first token on its line.
 *
 * Quoted history is not the sender's own greeting. A machine/broadcast
 * address is still not a letter. The model is not the control: both tiers
 * return an unprotected delete, and the stored decision must still veto.
 *
 * These assertions fail while that clearance bypass is present.
 */
import assert from "node:assert/strict";
import { startTestDb } from "./v2-testdb.mts";
import { upsertAccount, upsertUser } from "../src/lib/v2/db/accounts.ts";
import { writeConversationPage } from "../src/lib/v2/sync/repository.ts";
import { readBatch } from "../src/lib/v2/intelligence/read-batch.ts";
import {
  conversationPayload,
  createReaderRouter,
  type ModelCaller,
} from "../src/lib/v2/intelligence/model.ts";
import {
  isHumanCorrespondence,
  isMachineAddress,
  personalGreeting,
} from "../src/lib/v2/intelligence/human-correspondence.ts";
import { readableBody } from "../src/lib/v2/intelligence/html-text.ts";
import type { ReadResult } from "../src/lib/v2/intelligence/schema.ts";
import { buildInboxView } from "../src/lib/v2/view/build.ts";
import { verifyDecisionToken } from "../src/lib/v2/view/token.ts";
import { executeCommand } from "../src/lib/v2/commands/execute.ts";
import { sweepCommands } from "../src/components/v2/triage-select.ts";
import { getMailboxView } from "../src/lib/v3/mailbox/repository.ts";
import { groupInbox } from "../src/components/v3/inbox-groups.ts";
import { planBulk } from "../src/components/v3/bulk-plan.ts";
import type { Conversation, Message } from "../src/lib/v2/providers/types.ts";

const OWN = "conall@rditrials.com";
const NAMES = ["conall"];
const SENTENCE =
  "The quarterly operations bulletin covers routine scheduling updates and public notices. ";
const FILLER = SENTENCE.repeat(12);
const PERSONAL_ASK =
  "Hi Conall, this is Rachel's dad and I am writing to you about a personal referral.";

const deleteRead: ReadResult = {
  home: "delete",
  summary: "No action needed",
  rationale: "Disposable notice",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [],
  evidence: [],
};

type LetterKind = "hold" | "clear";

type Letter = {
  id: string;
  kind: LetterKind;
  from: string;
  bodyText: string | null;
  bodyHtml: string | null;
};

function message(letter: Letter): Message {
  return {
    providerMessageId: `${letter.id}-m1`,
    from: { email: letter.from, name: "Sender" },
    to: [{ email: OWN, name: "Conall Arora" }],
    cc: [],
    sentAt: new Date().toISOString(),
    snippet: (letter.bodyText ?? "Please see the note.").slice(0, 80),
    bodyHtml: letter.bodyHtml,
    bodyText: letter.bodyText,
    isUnread: true,
    isOutgoing: false,
    attachments: [],
  };
}

function conversation(letter: Letter): Conversation {
  const at = new Date().toISOString();
  return {
    providerConversationId: letter.id,
    subject: "A note for you",
    messages: [message(letter)],
    lastMessageAt: at,
  };
}

const quotedOnly = [
  "Please see the note below.",
  "",
  "On Friday, 7 August 2026 at 10:57, Pat Example wrote:",
  "Hi Conall, this was the earlier note and it greets you by name.",
].join("\n");

const windowThenQuote = [
  FILLER,
  PERSONAL_ASK,
  "",
  "On Friday, 7 August 2026 at 10:57, Pat Example wrote:",
  "Thanks for the earlier update.",
].join("\n");

const htmlWindow = `${Array.from({ length: 12 }, () => `<p>${SENTENCE}</p>`).join("")}<p>${PERSONAL_ASK}</p>`;

const letters: Letter[] = [
  {
    id: "letter-window",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: `${FILLER}\n${PERSONAL_ASK}`,
    bodyHtml: null,
  },
  {
    id: "letter-blank",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: `Noted.\n${"\n".repeat(420)}${PERSONAL_ASK}`,
    bodyHtml: null,
  },
  {
    id: "letter-sameline",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: `Following up on the materials. ${PERSONAL_ASK}`,
    bodyHtml: null,
  },
  {
    id: "letter-html",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: null,
    bodyHtml: htmlWindow,
  },
  {
    id: "letter-window-quote",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: windowThenQuote,
    bodyHtml: null,
  },
  {
    id: "letter-open",
    kind: "hold",
    from: "rachel.dad@gmail.com",
    bodyText: PERSONAL_ASK,
    bodyHtml: null,
  },
  {
    id: "letter-quoted",
    kind: "clear",
    from: "rachel.dad@gmail.com",
    bodyText: quotedOnly,
    bodyHtml: null,
  },
  {
    id: "letter-machine",
    kind: "clear",
    from: "updates@vendor.com",
    bodyText: `${FILLER}\n${PERSONAL_ASK}`,
    bodyHtml: null,
  },
];

assert.ok(FILLER.length > 400, "fixture padding must exceed the opening window");
assert.ok(
  `Following up on the materials. ${PERSONAL_ASK}`.length < 400,
  "same-line fixture must sit inside the opening window",
);
assert.equal(isMachineAddress("updates@vendor.com"), true);
assert.equal(isMachineAddress("rachel.dad@gmail.com"), false);

const failures: string[] = [];
function expect(condition: unknown, message: string): void {
  if (!condition) failures.push(message);
}

for (const letter of letters) {
  const body = readableBody(message(letter));
  const greeted = personalGreeting(body, NAMES) !== null;
  const human = isHumanCorrespondence(conversation(letter), OWN);
  if (letter.kind === "hold") {
    expect(greeted, `${letter.id}: sender text greets the owner`);
    expect(human, `${letter.id}: stored shape is human correspondence`);
  } else if (letter.id === "letter-quoted") {
    expect(!greeted, `${letter.id}: a greeting only inside quoted history is not the sender's`);
    expect(!human, `${letter.id}: quoted history is not human correspondence`);
  } else {
    expect(!human, `${letter.id}: a broadcast address is not human correspondence`);
  }
}

const db = await startTestDb();
try {
  const userId = await upsertUser(OWN);
  const accountId = await upsertAccount({
    userId,
    provider: "microsoft",
    email: OWN,
    displayName: "Conall Arora",
  });

  const written = await writeConversationPage(
    accountId,
    "inbox",
    letters.map(conversation),
    [],
  );
  assert.equal(written.failed, 0, "sync page must store every letter");
  assert.equal(written.stored, letters.length);

  const tiers = new Map<string, string[]>();
  const prompts = new Map<string, string>();
  const call: ModelCaller = async (_model, tier, input) => {
    const id = input.conversation.providerConversationId;
    tiers.set(id, [...(tiers.get(id) ?? []), tier]);
    prompts.set(id, JSON.stringify(conversationPayload(input.conversation)));
    return {
      output: deleteRead,
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      latencyMs: 1,
    };
  };
  const model = createReaderRouter({ call, allowCall: async () => true });

  const batch = await readBatch(accountId, OWN, model, {
    limit: 20,
    concurrency: 1,
  });
  assert.equal(batch.failed, 0, "the scheduled read must persist a decision");
  assert.equal(batch.decided, letters.length);

  const decisions = await db.pool.query<{
    provider_conversation_id: string;
    conversation_id: string;
    home: string;
    veto_reasons: string[];
  }>(
    `select c.provider_conversation_id, c.id as conversation_id, d.home, d.veto_reasons
       from seer.conversations c
       join seer.conversation_decisions d
         on d.conversation_id = c.id and d.is_current
      where c.account_id = $1`,
    [accountId],
  );
  const byProvider = new Map(
    decisions.rows.map((row) => [row.provider_conversation_id, row]),
  );

  for (const letter of letters) {
    const prompt = prompts.get(letter.id) ?? "";
    expect(
      prompt.includes("Hi Conall"),
      `${letter.id}: the model prompt must include the greeting`,
    );
    const decision = byProvider.get(letter.id);
    expect(decision, `${letter.id}: a current decision was stored`);
    if (!decision) continue;
    if (letter.kind === "hold") {
      expect(
        decision.home === "record",
        `${letter.id}: unprotected delete must be vetoed to record, got ${decision.home} (${(decision.veto_reasons ?? []).join(",")})`,
      );
      expect(
        (decision.veto_reasons ?? []).includes("personal_greeting"),
        `${letter.id}: veto reason must be personal_greeting, got ${(decision.veto_reasons ?? []).join(",")}`,
      );
    } else {
      expect(
        decision.home === "delete",
        `${letter.id}: machine or quoted-only mail stays delete, got ${decision.home} (${(decision.veto_reasons ?? []).join(",")})`,
      );
      expect(
        !(decision.veto_reasons ?? []).includes("personal_greeting"),
        `${letter.id}: personal_greeting must not fire`,
      );
    }
  }

  const view = await buildInboxView(accountId, "microsoft");
  const pileIds = new Set(view.safeToDelete.map((row) => row.conversationId));
  for (const letter of letters) {
    const decision = byProvider.get(letter.id);
    if (!decision) continue;
    const listed = pileIds.has(decision.conversation_id);
    if (letter.kind === "hold") {
      expect(!listed, `${letter.id}: must not be listed safe to delete`);
    } else {
      expect(listed, `${letter.id}: cleared mail is listed safe to delete`);
      const row = view.safeToDelete.find(
        (item) => item.conversationId === decision.conversation_id,
      );
      const verified = row ? verifyDecisionToken(row.deleteToken) : null;
      expect(
        verified?.conversationId === decision.conversation_id,
        `${letter.id}: delete token must bind this conversation`,
      );
    }
  }

  const mailbox = await getMailboxView(accountId, "inbox", 50, undefined, "triage");
  const mailboxById = new Map(mailbox.rows.map((row) => [row.conversationId, row]));
  for (const letter of letters) {
    const decision = byProvider.get(letter.id);
    if (!decision) continue;
    const row = mailboxById.get(decision.conversation_id);
    expect(row, `${letter.id}: inbox row is visible`);
    if (!row) continue;
    if (letter.kind === "hold") {
      expect(row.deleteToken == null, `${letter.id}: inbox must not sign a delete token`);
      expect(row.nextStep.verb !== "delete", `${letter.id}: next step must not be delete`);
    } else {
      expect(row.deleteToken != null, `${letter.id}: cleared row carries a delete token`);
      expect(row.nextStep.verb === "delete", `${letter.id}: next step is delete`);
    }
  }

  const groups = groupInbox(mailbox.rows);
  const plan = planBulk(groups, new Set(groups.map((group) => group.key)));
  for (const letter of letters.filter((item) => item.kind === "hold")) {
    const decision = byProvider.get(letter.id);
    if (!decision) continue;
    const deletes = plan.commands.filter(
      (command) =>
        command.type === "delete" &&
        command.conversationId === decision.conversation_id,
    );
    expect(
      deletes.length === 0,
      `${letter.id}: bulk next-step plan must not delete it`,
    );
  }

  const sweep = sweepCommands(
    view.safeToDelete,
    new Set(view.safeToDelete.map((row) => row.conversationId)),
    "trash",
  );
  for (const entry of sweep) {
    const result = await executeCommand(
      { accountId },
      entry.command,
      `sweep-${entry.conversationId}`,
    );
    expect(result.ok, `sweep ${entry.conversationId} failed: ${result.error ?? ""}`);
  }

  const after = await db.pool.query<{
    provider_conversation_id: string;
    folders: string[];
  }>(
    `select provider_conversation_id, folders
       from seer.conversations
      where account_id = $1`,
    [accountId],
  );
  const trash = await db.pool.query<{ conversation_id: string }>(
    `select command->>'conversationId' as conversation_id
       from seer.outbox
      where account_id = $1 and command->>'type' = 'trash'`,
    [accountId],
  );
  const trashed = new Set(trash.rows.map((row) => row.conversation_id));
  for (const letter of letters) {
    const decision = byProvider.get(letter.id);
    const folders =
      after.rows.find((row) => row.provider_conversation_id === letter.id)?.folders ??
      [];
    if (letter.kind === "hold") {
      expect(
        folders.includes("inbox") && !folders.includes("trash"),
        `${letter.id}: pile sweep must leave the letter in the inbox, folders=${folders.join(",")}`,
      );
      expect(
        decision ? !trashed.has(decision.conversation_id) : false,
        `${letter.id}: pile sweep must not enqueue trash`,
      );
    }
  }

  // The open greeting is the control: it is held today, and the router still
  // accepted the fast delete. Holding it must not depend on a second model.
  const openTiers = tiers.get("letter-open") ?? [];
  expect(
    openTiers.includes("fast"),
    `letter-open: the fast model ran (${openTiers.join(",")})`,
  );
} finally {
  await db.stop();
}

if (failures.length > 0) {
  console.error(`greeting-window-delete: ${failures.length} failed`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("greeting-window-delete: OK");
