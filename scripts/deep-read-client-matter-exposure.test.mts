/**
 * Client legal and matter identifiers must not ship in the grading
 * instructions. The repository is public, so those strings are readable
 * with no account. These assertions fail while the examples are still
 * present and pass once the instructions use synthetic names only.
 *
 * Run: npx tsx scripts/deep-read-client-matter-exposure.test.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "ai") {
      return {
        url: new URL("./ai-generate-text-capture.mjs", import.meta.url).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

for (const name of [
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "AI_GATEWAY_API_KEY",
  "VERCEL_OIDC_TOKEN",
  "VERCEL",
]) {
  delete process.env[name];
}

type CapturedCall = {
  system: string;
  responseFormat?: { type?: string; schema?: unknown };
  error?: string;
};

function promptCapture(): CapturedCall[] {
  const calls = (globalThis as { __seerPromptCapture?: CapturedCall[] })
    .__seerPromptCapture;
  if (!calls) {
    throw new Error("the generateText capture was not installed");
  }
  return calls;
}

const { readEmails } = await import("../src/lib/inbox/understanding.ts");
const { buildBrief } = await import("../src/lib/inbox/matters.ts");
const { callGatewayModel } = await import(
  "../src/lib/v2/intelligence/model.ts"
);

/**
 * Identifiers the deep-read instructions use as the examples to imitate:
 * a colleague, a university confidentiality agreement, an internal
 * statement-of-work id, and the matter titles beside them.
 */
const DEEP_READ_MARKERS = [
  "Bilal",
  "UC Davis",
  "RDI_SOW-010",
  "Trademarking Support",
  "Roche anti-TPO",
  "Abbott sample requests",
];

/** Same class of example in the matters brief instructions. */
const MATTERS_MARKERS = [
  "Abbott sample requests",
  "Roche returned the signed SOW",
  "Werfen",
  "anti-TPO SOW",
  "Roche anti-TPO",
];

/** Same class of example in the chief-of-staff read instructions. */
const CHIEF_MARKERS = [
  "Rubrum Advising",
  "Lucianne Hill",
  "Dirk Weiss",
  "Roche anti-TPO",
];

function source(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), "utf8");
}

function instructionText(call: CapturedCall): string {
  return [call.system, JSON.stringify(call.responseFormat ?? null)].join("\n");
}

function hits(text: string, markers: string[]): string[] {
  return markers.filter((marker) => text.includes(marker));
}

const failures: string[] = [];

function assertClean(label: string, text: string, markers: string[]): void {
  const found = hits(text, markers);
  if (found.length > 0) {
    failures.push(
      `${label} still contains client matter identifiers: ${found.join(", ")}`,
    );
  }
}

function takeCaptured(): CapturedCall[] {
  const bucket = promptCapture();
  const calls = bucket.splice(0, bucket.length);
  for (const call of calls) {
    assert.equal(call.responseFormat?.type, "json");
    assert.equal(typeof call.responseFormat?.schema, "object");
  }
  return calls;
}

// The file an unauthenticated reader opens, including comments that are
// not sent to the model but are in the same module as the prompt.
assertClean(
  "src/lib/inbox/understanding.ts",
  source("../src/lib/inbox/understanding.ts"),
  DEEP_READ_MARKERS,
);
assertClean(
  "src/lib/inbox/matters.ts",
  source("../src/lib/inbox/matters.ts"),
  MATTERS_MARKERS,
);
assertClean(
  "src/lib/v2/intelligence/model.ts",
  source("../src/lib/v2/intelligence/model.ts"),
  CHIEF_MARKERS,
);

await readEmails(
  [
    {
      id: "m1",
      threadId: "t1",
      fromEmail: "sender@example.com",
      fromName: "Sender",
      subject: "Hello",
      snippet: "A short note.",
      body: "Nothing about a contract.",
    },
  ],
  {
    functions: ["sales — contracting"],
    fetchBody: async () => "Nothing about a contract.",
  },
);
const deepReadCalls = takeCaptured();
assert.ok(
  deepReadCalls.length >= 1,
  "readEmails did not submit a deep-read prompt",
);
for (const call of deepReadCalls) {
  assertClean("readEmails system prompt and schema", instructionText(call), DEEP_READ_MARKERS);
}

try {
  await buildBrief("owner@example.com", [
    {
      id: "m1",
      threadId: "t1",
      fromEmail: "person@example.com",
      fromName: "Person",
      subject: "Update",
      snippet: "Following up.",
      receivedAt: "2026-08-01T00:00:00.000Z",
      isUnread: false,
    },
  ]);
} catch {
  // The capture returns an empty object. Clustering may reject it after
  // the prompt and schema have already been recorded.
}
const matterCalls = takeCaptured();
assert.ok(
  matterCalls.length >= 1,
  "buildBrief did not submit a matters prompt",
);
for (const call of matterCalls) {
  assertClean("buildBrief system prompt and schema", instructionText(call), MATTERS_MARKERS);
}

try {
  await callGatewayModel("google/gemini-3.1-flash-lite", "fast", {
    accountId: "acct" as never,
    conversationId: "conv" as never,
    contextText: "no prior relationship on record",
    routingFacts: {
      senderIsKnown: false,
      senderIsInternal: false,
      liveMatterId: null,
      addressedDirectly: true,
    },
    conversation: {
      providerConversationId: "c1",
      subject: "Hello",
      lastMessageAt: "2026-08-01T00:00:00.000Z",
      messages: [
        {
          providerMessageId: "p1",
          from: { email: "person@example.com", name: "Person" },
          to: [{ email: "owner@example.com" }],
          cc: [],
          sentAt: "2026-08-01T00:00:00.000Z",
          snippet: "Hello",
          bodyHtml: null,
          bodyText: "Hello",
          isUnread: true,
          isOutgoing: false,
          attachments: [],
        },
      ],
    },
  });
} catch {
  // Normalization of the empty capture runs after the prompt is recorded.
}
const chiefCalls = takeCaptured();
assert.ok(
  chiefCalls.length >= 1,
  "callGatewayModel did not submit a chief-of-staff prompt",
);
for (const call of chiefCalls) {
  assertClean(
    "callGatewayModel system prompt and schema",
    instructionText(call),
    CHIEF_MARKERS,
  );
}

assert.deepEqual(failures, [], failures.join("\n"));
