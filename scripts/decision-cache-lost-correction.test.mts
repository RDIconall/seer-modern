/**
 * Spec for the lost user-correction bug in the mailbox decision document.
 *
 * saveDecisions reads the whole document, edits it in memory, and writes
 * that object back. Inbox grading (deferred on Today and the mailbox,
 * inline on the other batch graders) and the correction endpoint both
 * publish through that write. These tests fail while a publish can replace
 * a correction that committed after the publisher took its snapshot.
 *
 * They pass once every message key from a correction that is already on
 * disk at publish time is still there afterwards, including when the
 * publisher's in-memory copy was taken earlier. A second read of the same
 * document before the write is not enough: the correction in these races
 * commits after that read, immediately before the bytes are published.
 *
 * Run:
 *   node --experimental-test-module-mocks --import tsx scripts/decision-cache-lost-correction.test.mts
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile as realWrite } from "node:fs/promises";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock } from "node:test";

const dataDir = await mkdtemp(path.join(tmpdir(), "seer-decisions-"));
process.env.SEER_DATA_DIR = dataDir;
process.env.SEER_GEMINI_MODEL = "gemini-2.5-flash";
process.env.GOOGLE_GENERATIVE_AI_API_KEY = "placeholder-gemini-key";
process.env.GEMINI_API_KEY = "placeholder-gemini-key";
delete process.env.VERCEL;
delete process.env.VERCEL_OIDC_TOKEN;
delete process.env.AI_GATEWAY_API_KEY;
delete process.env.POSTGRES_URL;
delete process.env.POSTGRES_PRISMA_URL;
delete process.env.DATABASE_URL;
delete process.env.SEER_V2_DATABASE_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;

let inCorrection = false;
let beforeDecisionPublish: null | (() => Promise<void>) = null;

function isDecisionDoc(file: unknown): boolean {
  const base = path.basename(String(file));
  // decisions:${email} and a per-message decisions:${email}:… key.
  return base.startsWith("decisions-") || base.startsWith("decision-");
}

fs.writeFile = (async (file: unknown, data: unknown, opts?: unknown) => {
  if (beforeDecisionPublish && !inCorrection && isDecisionDoc(file)) {
    const run = beforeDecisionPublish;
    beforeDecisionPublish = null;
    inCorrection = true;
    try {
      await run();
    } finally {
      inCorrection = false;
    }
  }
  return realWrite(file as never, data as never, opts as never);
}) as typeof fs.writeFile;

type GmailWrite = { ids: string[]; addLabelIds: string[] };

const gmailWrites: GmailWrite[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
  const url = String(input instanceof Request ? input.url : input);
  if (
    url.includes("generativelanguage.googleapis.com") &&
    url.includes(":generateContent")
  ) {
    const request = JSON.parse(String(init?.body ?? "{}")) as {
      contents?: { parts?: { text?: string }[] }[];
    };
    const prompt = request.contents?.[0]?.parts?.find((part) => part.text)?.text;
    const rows = JSON.parse(prompt ?? "[]") as { id: string }[];
    const payload = {
      items: rows.map((row) => ({
        id: row.id,
        action: "delete_now",
        confidence: 0.91,
        reason: "No consequence",
        instruction: "Delete",
        task: "none",
        category: "Promo",
        sender: "machine",
        credible: false,
        importance: 0,
        deed: "none",
      })),
    };
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text: JSON.stringify(payload) }] },
            finishReason: "STOP",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  if (url.includes("gmail.googleapis.com")) {
    if (url.includes("/messages/batchModify")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as GmailWrite;
      gmailWrites.push({
        ids: body.ids ?? [],
        addLabelIds: body.addLabelIds ?? [],
      });
    }
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return realFetch(input as never, init as never);
}) as typeof fetch;

const signedIn: {
  current: {
    email: string;
    provider: "google";
    accessToken: string;
    name: string;
    accountId: string;
  } | null;
} = { current: null };

mock.module("@/lib/mail/session", {
  namedExports: {
    requireMailSession: async () => signedIn.current,
  },
});

const { TODAY_SECTION_ORDER, classifyMessage } = await import(
  "../src/lib/inbox/classify.ts"
);
const { buildActionGuideQuick } = await import(
  "../src/lib/inbox/action-guide.ts"
);
const {
  PROMPT_VERSION,
  classifyInboxWithAssistant,
} = await import("../src/lib/inbox/gemini-triage.ts");
const { makeGmailLabelStore } = await import("../src/lib/mail/seer-labels.ts");
const { kvSet } = await import("../src/lib/store/kv.ts");
const { loadDecisions } = await import("../src/lib/store/decision-cache.ts");
const { POST: correctPost } = await import("../src/app/api/correct/route.ts");

type Grade = {
  id: string;
  fromEmail: string;
  fromName: string;
  subject: string;
  snippet: string;
  receivedAt: string;
};

function mail(id: string, fromEmail: string): Grade {
  return {
    id,
    fromEmail,
    fromName: "Shop",
    subject: "Canvas shoes on sale this weekend",
    snippet: "Browse the latest styles in our shop.",
    receivedAt: new Date().toISOString(),
  };
}

function history(email: string) {
  return {
    accountEmail: email,
    builtAt: new Date().toISOString(),
    contacts: {},
    engagedCount: 0,
    contactCount: 0,
  };
}

async function correctMessage(
  email: string,
  id: string,
  action: "act_today" | "respond",
) {
  signedIn.current = {
    email,
    provider: "google",
    accessToken: "placeholder-access-token",
    name: "Signed In",
    accountId: "acct-placeholder",
  };
  await labelStore(email);
  const response = await correctPost(
    new Request("http://localhost/api/correct", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, action }),
    }),
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
}

const DELETE_LABEL = "Label_delete";
const ACT_LABEL = "Label_act";

async function labelStore(email: string) {
  await kvSet(`gmail-labels:${email}`, {
    builtAt: new Date().toISOString(),
    map: {
      delete_now: DELETE_LABEL,
      act_today: ACT_LABEL,
      respond: "Label_respond",
      read_and_archive: "Label_archive",
      read_and_delete: "Label_read_delete",
      unsubscribe: "Label_unsub",
      review_subscription: "Label_review",
      glance_promo: "Label_glance",
      needs_review: "Label_review_needed",
    },
  });
  const store = await makeGmailLabelStore("placeholder-access-token", email);
  assert.ok(store, "Gmail label store should build from the cached label map");
  return store;
}

function deleteIds(): string[] {
  return gmailWrites
    .filter((write) => write.addLabelIds.includes(DELETE_LABEL))
    .flatMap((write) => write.ids);
}

function todaySection(action: string | undefined): string | undefined {
  return TODAY_SECTION_ORDER.find((section) => section === action);
}

let failures = 0;

async function check(name: string, fn: () => Promise<void>) {
  gmailWrites.length = 0;
  beforeDecisionPublish = null;
  try {
    await fn();
    console.log(`  ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(
      `  FAIL ${name}\n       ${error instanceof Error ? error.message : error}`,
    );
  }
}

async function grade(
  email: string,
  items: Grade[],
  defer: boolean,
  labels: Awaited<ReturnType<typeof labelStore>> | null,
) {
  let deferred: (() => Promise<void>) | undefined;
  const decisions = await classifyInboxWithAssistant(
    email,
    items,
    history(email),
    () => null,
    classifyMessage,
    {
      labels,
      geminiEnabled: true,
      deferAi: defer,
      onDeferred: defer
        ? (run) => {
            deferred = run;
          }
        : undefined,
    },
  );
  return { decisions, deferred };
}

console.log("decision cache lost correction");

await check(
  "deferred grading keeps a correction committed before its snapshot is published",
  async () => {
    const email = "deferred-gap@example.com";
    const gray = mail("msg-gray", "noreply@promo.example");
    const flagged = mail("msg-flagged", "noreply@other.example");
    const labels = await labelStore(email);
    const first = await grade(email, [gray], true, labels);
    assert.ok(first.deferred, "Today and the mailbox schedule the deferred grader");
    assert.equal(first.decisions.get(gray.id)?.pending, true);

    beforeDecisionPublish = () => correctMessage(email, flagged.id, "act_today");
    await first.deferred();

    const saved = await loadDecisions(
      email,
      [flagged.id, gray.id],
      PROMPT_VERSION,
    );
    gmailWrites.length = 0;
    const second = await grade(email, [flagged], false, labels);
    const again = second.decisions.get(flagged.id);
    const guide = again
      ? buildActionGuideQuick(again, flagged.subject, flagged.fromName, flagged.snippet)
      : undefined;
    assert.equal(saved.get(gray.id)?.action, "delete_now");
    assert.equal(
      saved.get(flagged.id)?.source,
      "override",
      `correction missing after deferred publish; cache=${JSON.stringify([...saved])}; next load action=${again?.action} section=${todaySection(guide?.action)} gmail=${JSON.stringify(gmailWrites)}`,
    );
    assert.equal(saved.get(flagged.id)?.action, "act_today");
    assert.equal(again?.source, "override");
    assert.equal(again?.action, "act_today");
    assert.equal(todaySection(guide?.action), "act_today");
    assert.ok(
      !deleteIds().includes(flagged.id),
      `next load rewrote the Gmail label to delete: ${JSON.stringify(gmailWrites)}`,
    );
  },
);

await check(
  "inline grading keeps a correction committed before its snapshot is published",
  async () => {
    const email = "inline-gap@example.com";
    const gray = mail("msg-inline-gray", "noreply@promo.example");
    const flagged = mail("msg-inline-flagged", "noreply@other.example");
    beforeDecisionPublish = () => correctMessage(email, flagged.id, "act_today");
    await grade(email, [gray], false, null);

    const saved = await loadDecisions(
      email,
      [flagged.id, gray.id],
      PROMPT_VERSION,
    );
    assert.equal(saved.get(gray.id)?.action, "delete_now");
    assert.equal(saved.get(flagged.id)?.source, "override");
    assert.equal(saved.get(flagged.id)?.action, "act_today");
  },
);

await check(
  "deferred grading does not replace a correction of the message it grades",
  async () => {
    const email = "same-message@example.com";
    const flagged = mail("msg-same", "noreply@promo.example");
    const labels = await labelStore(email);
    const first = await grade(email, [flagged], true, labels);
    assert.ok(first.deferred);
    await correctMessage(email, flagged.id, "act_today");
    gmailWrites.length = 0;
    await first.deferred();

    const saved = await loadDecisions(email, [flagged.id], PROMPT_VERSION);
    assert.equal(
      saved.get(flagged.id)?.source,
      "override",
      `grader replaced the correction with ${saved.get(flagged.id)?.source ?? "nothing"}; gmail=${JSON.stringify(gmailWrites)}`,
    );
    assert.equal(saved.get(flagged.id)?.action, "act_today");
    assert.ok(
      !deleteIds().includes(flagged.id),
      `deferred publish labeled the corrected message delete: ${JSON.stringify(gmailWrites)}`,
    );

    gmailWrites.length = 0;
    const second = await grade(email, [flagged], false, labels);
    const again = second.decisions.get(flagged.id);
    const guide = again
      ? buildActionGuideQuick(again, flagged.subject, flagged.fromName, flagged.snippet)
      : undefined;
    assert.equal(again?.cached, true);
    assert.equal(again?.action, "act_today");
    assert.equal(todaySection(guide?.action), "act_today");
    assert.ok(!deleteIds().includes(flagged.id));
  },
);

await check(
  "two correction requests keep both message overrides",
  async () => {
    const email = "two-corrections@example.com";
    const firstId = "msg-correct-a";
    const secondId = "msg-correct-b";
    signedIn.current = {
      email,
      provider: "google",
      accessToken: "placeholder-access-token",
      name: "Signed In",
      accountId: "acct-placeholder",
    };
    beforeDecisionPublish = () => correctMessage(email, secondId, "respond");
    const first = await correctPost(
      new Request("http://localhost/api/correct", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: firstId, action: "act_today" }),
      }),
    );
    assert.equal(first.status, 200, await first.text());

    const saved = await loadDecisions(
      email,
      [firstId, secondId],
      PROMPT_VERSION,
    );
    assert.equal(saved.get(firstId)?.source, "override");
    assert.equal(saved.get(firstId)?.action, "act_today");
    assert.equal(saved.get(secondId)?.source, "override");
    assert.equal(saved.get(secondId)?.action, "respond");
  },
);

await check(
  "an unsigned correction request does not write a decision",
  async () => {
    const email = "unsigned@example.com";
    signedIn.current = null;
    const response = await correctPost(
      new Request("http://localhost/api/correct", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "msg-unsigned", action: "act_today" }),
      }),
    );
    assert.equal(response.status, 401);
    const saved = await loadDecisions(email, ["msg-unsigned"], PROMPT_VERSION);
    assert.equal(saved.size, 0);
  },
);

if (failures > 0) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
