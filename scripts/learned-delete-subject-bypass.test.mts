/**
 * Spec for the learned-delete subject bypass.
 *
 * A sender the mailbox owner has consistently trashed earns delete_now.
 * A new message from that address must keep that delete unless a later
 * read of THIS message confirms it is a record the user would search for.
 * The words receipt, itinerary, invoice, statement, and confirmation in
 * the subject are not that confirmation, and the body is not consulted.
 *
 * These assertions fail while that subject exception is in place.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.SEER_DATA_DIR = mkdtempSync(
  path.join(tmpdir(), "seer-learned-delete-"),
);
for (const key of [
  "GEMINI_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "VERCEL",
  "POSTGRES_URL",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
]) {
  delete process.env[key];
}

const { classifyMessage } = await import("../src/lib/inbox/classify.ts");
const {
  classifyInboxWithAssistant,
  isGeminiConfigured,
} = await import("../src/lib/inbox/gemini-triage.ts");
const { learnedPrior, loadActionMemory, recordSenderAction } = await import(
  "../src/lib/store/action-memory.ts"
);

const OWNER = "owner@mailbox.test";
const MUTED = "muted-sender@example.com";
const THIN = "occasional@example.com";

const NOT_A_RECORD =
  "Hello. This note has no dollar amount and nothing to file later.";

let failures = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.error(
      `  FAIL ${name}\n       ${e instanceof Error ? e.message : e}`,
    );
  }
}

function memoryOf(trash: number, archive = 0) {
  return {
    archive,
    trash,
    lastAt: "2026-11-01T00:00:00.000Z",
  };
}

async function grade(
  items: {
    id: string;
    fromEmail: string;
    subject: string;
    snippet?: string;
  }[],
  actionMemory: Record<
    string,
    { archive: number; trash: number; lastAt: string }
  >,
) {
  const bodyReads: string[] = [];
  const decisions = await classifyInboxWithAssistant(
    OWNER,
    items.map((item) => ({
      id: item.id,
      fromEmail: item.fromEmail,
      fromName: "Muted List",
      subject: item.subject,
      snippet: item.snippet ?? NOT_A_RECORD,
      receivedAt: new Date().toISOString(),
    })),
    null,
    () => null,
    classifyMessage,
    {
      actionMemory,
      geminiEnabled: false,
      fetchBody: async (id) => {
        bodyReads.push(id);
        return NOT_A_RECORD;
      },
    },
  );
  return { decisions, bodyReads };
}

console.log("learned delete subject bypass");

await check("three consistent trashes record a delete-now prior", async () => {
  for (let n = 0; n < 3; n += 1) {
    await recordSenderAction(OWNER, MUTED, "trash");
  }
  const memory = await loadActionMemory(OWNER);
  const prior = learnedPrior(memory, "Muted-Sender@Example.com");
  assert.ok(prior);
  assert.equal(prior.action, "delete_now");
  assert.equal(prior.dominant, "trash");
  assert.equal(prior.count, 3);
});

await check(
  "the same sender without a record word is still deleted",
  async () => {
    const memory = await loadActionMemory(OWNER);
    const { decisions } = await grade(
      [
        {
          id: "plain",
          fromEmail: "Muted-Sender@Example.com",
          subject: "Weekly notes",
        },
      ],
      memory,
    );
    const result = decisions.get("plain");
    assert.ok(result);
    assert.equal(result.action, "delete_now");
    assert.equal(result.source, "learned");
    assert.equal(result.debug.ruleId, "learned-trash");
  },
);

const RECORD_WORDS = [
  "Your receipt",
  "Invoice",
  "Monthly statement",
  "Trip itinerary",
  "Booking confirmation",
  "Your RECEIPT",
  "Receipts",
] as const;

for (const subject of RECORD_WORDS) {
  await check(
    `subject "${subject}" does not skip a learned delete`,
    async () => {
      const memory = await loadActionMemory(OWNER);
      const id = `word-${subject.replace(/\W+/g, "-").toLowerCase()}`;
      const { decisions } = await grade(
        [
          {
            id,
            fromEmail: MUTED,
            subject,
            snippet: NOT_A_RECORD,
          },
        ],
        memory,
      );
      const result = decisions.get(id);
      assert.ok(result);
      assert.equal(
        result.action,
        "delete_now",
        `graded ${result.action} via ${result.source} (${result.debug.ruleId}): ${result.reason}`,
      );
      assert.equal(result.source, "learned");
      assert.equal(result.debug.ruleId, "learned-trash");
    },
  );
}

await check(
  "a record word only in the body still leaves the learned delete in place",
  async () => {
    const memory = await loadActionMemory(OWNER);
    const { decisions } = await grade(
      [
        {
          id: "body-only",
          fromEmail: MUTED,
          subject: "Weekly notes",
          snippet: "Here is a receipt, an invoice, and a confirmation.",
        },
      ],
      memory,
    );
    const result = decisions.get("body-only");
    assert.ok(result);
    assert.equal(result.action, "delete_now");
    assert.equal(result.source, "learned");
  },
);

await check(
  "two trashes are not enough to invent a learned delete",
  async () => {
    await recordSenderAction(OWNER, THIN, "trash");
    await recordSenderAction(OWNER, THIN, "trash");
    const memory = await loadActionMemory(OWNER);
    assert.equal(learnedPrior(memory, THIN), null);
    const { decisions } = await grade(
      [
        {
          id: "thin",
          fromEmail: THIN,
          subject: "Your receipt",
        },
      ],
      memory,
    );
    const result = decisions.get("thin");
    assert.ok(result);
    assert.notEqual(result.source, "learned");
  },
);

await check(
  "needs-you language still surfaces a muted sender",
  async () => {
    const memory = await loadActionMemory(OWNER);
    const { decisions } = await grade(
      [
        {
          id: "failed",
          fromEmail: MUTED,
          subject: "Your receipt",
          snippet: "The payment failed and the card was declined.",
        },
      ],
      memory,
    );
    const result = decisions.get("failed");
    assert.ok(result);
    assert.equal(result.action, "act_today");
    assert.notEqual(result.action, "delete_now");
  },
);

await check("this run cannot reach a shared model", () => {
  assert.equal(isGeminiConfigured(), false);
});

if (failures > 0) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
