/**
 * Spec for the paid-word exception in inbox grading.
 *
 * A message that still says an amount is due must be graded act-today
 * (hand-pay) even when the same subject or preview also contains a
 * settled phrase such as "paid", "this is a receipt", or "no payment
 * due". That combined check has to hold in the local rules and in the
 * needs-you exception, so a learned or taught trash rule, a rules
 * cache entry, or a saved dismissive label cannot hide the bill.
 *
 * These tests fail while that exception treats any settled phrase as
 * proof nothing is owed. They are the spec for the fix.
 *
 * Run: tsx scripts/paid-word-bill-grade.test.mts
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.SEER_DATA_DIR = mkdtempSync(
  path.join(os.tmpdir(), "seer-paid-word-"),
);

const { classifyMessage, needsYouEscape } = await import(
  "../src/lib/inbox/classify.ts"
);
const { classifyInboxWithAssistant, PROMPT_VERSION } = await import(
  "../src/lib/inbox/gemini-triage.ts"
);
const { saveDecisions } = await import("../src/lib/store/decision-cache.ts");
const { kvSet } = await import("../src/lib/store/kv.ts");
const { primaryMailAction } = await import("../src/lib/inbox/types.ts");

const SENDER = "jane.harper@citywater.example";
const ACCOUNT = "owner@company.example";

/** Body text the open-message route feeds the grader (first 2000 chars). */
function openSnippet(body: string): string {
  return body.slice(0, 2000);
}

type Grade = {
  action: string;
  source?: string;
  ruleId: string;
  cached?: boolean;
};

async function gradeOpen(
  id: string,
  subject: string,
  body: string,
  opts: {
    account?: string;
    override?: "delete_now" | "read_and_delete" | "read_and_archive" | null;
    actionMemory?: {
      archive: number;
      trash: number;
      lastAt: string;
    };
    label?: "delete_now" | "read_and_delete" | "read_and_archive";
    rulesCache?: "read_and_delete" | "delete_now" | "read_and_archive";
  } = {},
): Promise<Grade> {
  const account = opts.account ?? ACCOUNT;
  if (opts.rulesCache) {
    await saveDecisions(
      account,
      new Map([
        [
          id,
          {
            action: opts.rulesCache,
            confidence: "MED",
            reason: "older rules read",
            source: "rules",
            ruleId: "default-skim-delete",
            ts: Date.now(),
            v: PROMPT_VERSION,
          },
        ],
      ]),
    );
  }
  if (opts.label) {
    await kvSet(`labels-era:${account.toLowerCase()}`, PROMPT_VERSION);
  }
  const decisions = await classifyInboxWithAssistant(
    account,
    [
      {
        id,
        fromEmail: SENDER,
        fromName: "City Water",
        subject,
        // Same transformation as GET /api/messages/[id]: the body, not
        // the provider preview, is what the reader grades, capped at 2000.
        snippet: openSnippet(body),
        receivedAt: new Date().toISOString(),
        labelIds: opts.label ? ["Label_dismiss"] : undefined,
      },
    ],
    null,
    async () => opts.override ?? null,
    classifyMessage,
    {
      geminiEnabled: false,
      actionMemory: opts.actionMemory
        ? { [SENDER]: opts.actionMemory }
        : undefined,
      labels: opts.label
        ? {
            lookup: () => opts.label ?? null,
            persist: async () => {},
          }
        : undefined,
    },
  );
  const result = decisions.get(id);
  assert.ok(result, `grader returned no decision for ${id}`);
  return {
    action: result.action,
    source: result.source,
    ruleId: result.debug.ruleId,
    cached: result.cached,
  };
}

let failures = 0;

function expect(cond: unknown, detail: string, problems: string[]) {
  if (!cond) problems.push(detail);
}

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

console.log("paid-word bill grade");

const HAND_PAY = [
  {
    name: "amount due plus paid",
    subject: "Amount due: $450",
    body: "Please pay this balance. Paid.",
  },
  {
    name: "please pay plus this is a receipt",
    subject: "Notice",
    body: "Please pay $450. This is a receipt.",
  },
  {
    name: "amount due plus no payment due",
    subject: "Amount due: $450",
    body: "No payment due.",
  },
  {
    name: "amount due in the subject and paid only in the body",
    subject: "Amount due: $450",
    body: "Reference 8841. Paid.",
  },
] as const;

await check("needs-you escape stays open when a bill also says it is settled", () => {
  const problems: string[] = [];
  for (const sample of HAND_PAY) {
    const escape = needsYouEscape(sample.subject, openSnippet(sample.body));
    expect(escape === true, `${sample.name} escape=${escape}`, problems);
  }
  assert.deepEqual(problems, []);
});

await check("local rules grade a mixed bill act-today, not skim-and-delete", () => {
  const problems: string[] = [];
  for (const sample of HAND_PAY) {
    const result = classifyMessage({
      fromEmail: SENDER,
      fromName: "City Water",
      subject: sample.subject,
      snippet: openSnippet(sample.body),
    });
    expect(
      result.action === "act_today" &&
        result.debug.ruleId === "bill-due-pay" &&
        primaryMailAction(result.action) === "read",
      `${sample.name} action=${result.action} rule=${result.debug.ruleId}`,
      problems,
    );
  }
  assert.deepEqual(problems, []);
});

await check("opening the message grades a mixed bill act-today without the model", async () => {
  const problems: string[] = [];
  for (const sample of HAND_PAY) {
    const grade = await gradeOpen(
      `open-${sample.name}`,
      sample.subject,
      sample.body,
      { account: `open-${sample.name.replace(/[^a-z0-9]+/gi, "-")}@company.example` },
    );
    expect(
      grade.action === "act_today" &&
        /bill-due-pay/.test(grade.ruleId) &&
        primaryMailAction(grade.action as "act_today") === "read",
      `${sample.name} -> ${grade.action} (${grade.ruleId})`,
      problems,
    );
  }
  assert.deepEqual(problems, []);
});

await check("a learned trash rule cannot hide a bill that still says an amount is due", async () => {
  const now = new Date().toISOString();
  const priors = [
    { name: "trash", memory: { archive: 0, trash: 4, lastAt: now } },
    { name: "archive", memory: { archive: 4, trash: 0, lastAt: now } },
  ];
  const problems: string[] = [];
  for (const prior of priors) {
    for (const sample of HAND_PAY) {
      const grade = await gradeOpen(
        `learned-${prior.name}-${sample.name}`,
        sample.subject,
        sample.body,
        {
          account: `learned-${prior.name}-${sample.name.replace(/[^a-z0-9]+/gi, "-")}@company.example`,
          actionMemory: prior.memory,
        },
      );
      expect(
        grade.action === "act_today" &&
          grade.source !== "learned" &&
          primaryMailAction(grade.action as "act_today") === "read",
        `${prior.name} ${sample.name} stayed ${grade.action} via ${grade.source} ${grade.ruleId}`,
        problems,
      );
    }
  }
  assert.deepEqual(problems, []);
});

await check("a taught delete cannot hide a bill that still says an amount is due", async () => {
  const problems: string[] = [];
  for (const override of ["delete_now", "read_and_delete", "read_and_archive"] as const) {
    const grade = await gradeOpen(
      `taught-${override}`,
      "Amount due: $450",
      "Please pay this balance. Paid.",
      { account: `taught-${override}@company.example`, override },
    );
    expect(
      grade.action === "act_today" &&
        grade.source !== "override" &&
        primaryMailAction(grade.action as "act_today") === "read",
      `${override} stayed ${grade.action} via ${grade.source} ${grade.ruleId}`,
      problems,
    );
  }
  assert.deepEqual(problems, []);
});

await check("a saved rules dismissal cannot hide a bill that still says an amount is due", async () => {
  const problems: string[] = [];
  for (const cached of ["read_and_delete", "delete_now", "read_and_archive"] as const) {
    const grade = await gradeOpen(
      `cache-${cached}`,
      "Amount due: $450",
      "Please pay this balance. Paid.",
      { account: `cache-${cached}@company.example`, rulesCache: cached },
    );
    expect(
      grade.action === "act_today" && grade.cached !== true,
      `${cached} cache stuck as ${grade.action} cached=${grade.cached} ${grade.ruleId}`,
      problems,
    );
  }
  assert.deepEqual(problems, []);
});

await check("a saved dismissive label cannot hide a bill that still says an amount is due", async () => {
  const problems: string[] = [];
  for (const label of ["delete_now", "read_and_delete", "read_and_archive"] as const) {
    const grade = await gradeOpen(
      `label-${label}`,
      "Amount due: $450",
      "Please pay $450. This is a receipt.",
      { account: `label-${label}@company.example`, label },
    );
    expect(
      grade.action === "act_today" && !grade.ruleId.startsWith("label:"),
      `${label} label stuck as ${grade.action} ${grade.ruleId}`,
      problems,
    );
  }
  assert.deepEqual(problems, []);
});

await check("a plain bill with no settled phrase is still hand-pay", () => {
  const result = classifyMessage({
    fromEmail: SENDER,
    fromName: "City Water",
    subject: "Amount due: $450",
    snippet: "Please pay this balance.",
  });
  assert.equal(result.action, "act_today");
  assert.equal(result.debug.ruleId, "bill-due-pay");
  assert.equal(needsYouEscape("Amount due: $450", "Please pay this balance."), true);
});

await check("a settled receipt with no amount due is not hand-pay", () => {
  const subject = "Your receipt";
  const snippet = "This is a receipt. Payment received. Thank you for your payment.";
  assert.equal(needsYouEscape(subject, snippet), false);
  const result = classifyMessage({
    fromEmail: SENDER,
    fromName: "City Water",
    subject,
    snippet,
  });
  assert.notEqual(result.action, "act_today", result.debug.ruleId);
  assert.notEqual(result.debug.ruleId, "bill-due-pay");
});

await check("autopay still keeps a bill from becoming hand-pay", () => {
  const subject = "Amount due: $450";
  const snippet = "Your automatic payment is scheduled. Paid.";
  assert.equal(needsYouEscape(subject, snippet), false);
  const result = classifyMessage({
    fromEmail: SENDER,
    fromName: "City Water",
    subject,
    snippet,
  });
  assert.notEqual(result.action, "act_today", result.debug.ruleId);
  assert.notEqual(result.debug.ruleId, "bill-due-pay");
});

if (failures > 0) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("all passed");
