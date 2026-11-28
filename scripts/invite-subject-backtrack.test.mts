/**
 * Spec for the invitation-subject backtracking bug.
 *
 * These tests fail while inviteSignals still runs the overlapping
 * INVITE_SUBJECT regex on a mailbox that has at least one calendar
 * event. They pass once that match is bounded or replaced.
 *
 * Gmail rejects a Subject header longer than 998 characters
 * (https://knowledge.workspace.google.com/admin/gmail/gmail-message-header-limits).
 * The payloads below are the longest decoded subjects that still fit:
 * U+2028 is one RFC 2047 Q encoded-word and every other character is
 * a single ASCII octet. The product copies that decoded header onto
 * the triage item with no length cap:
 *   src/lib/mail/gmail.ts hydrateOne / getGmailMessage
 *   src/lib/inbox/gemini-triage.ts classifyInboxWithAssistant step 0b
 *   src/app/api/messages/[id]/route.ts direct inviteSignals call
 *
 * Brief, catch-up, and cron sync do not pass personal context into
 * grading, so they never reach this match and are not covered here.
 * Outlook's 255-character subject cap is too short to trip the same
 * stall; the Gmail-sized subject is the one these tests use.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

process.env.SEER_DATA_DIR = mkdtempSync(
  path.join(tmpdir(), "invite-subject-backtrack-"),
);

const { inviteSignals } = await import(
  "../src/lib/inbox/personal-context.ts"
);
const { classifyMessage } = await import("../src/lib/inbox/classify.ts");
const { classifyInboxWithAssistant } = await import(
  "../src/lib/inbox/gemini-triage.ts"
);

import type { PersonalContext } from "../src/lib/inbox/personal-context.ts";
import type { GeminiTriageItem } from "../src/lib/inbox/gemini-triage.ts";

const LINE_SEPARATOR = "\u2028";
const ENCODED_LINE_SEPARATOR = "=?UTF-8?Q?=E2=80=A8?=";
/** Characters after "Subject:" that Gmail will still accept. */
const GMAIL_SUBJECT_CAP = 998;
/** A fixed matcher returns in well under this. The vulnerable one does not. */
const MATCH_BUDGET_MS = 100;
const TRIAGE_BUDGET_MS = 200;

const EVENT_TITLE = "Quarterly planning";

function calendar(
  myStatus: "needsAction" | "accepted" = "needsAction",
): PersonalContext {
  return {
    builtAt: "2026-11-01T00:00:00.000Z",
    contacts: [],
    events: [
      {
        id: "evt-planning",
        subject: EVENT_TITLE,
        startsAt: "2026-12-01T15:00:00.000Z",
        attendees: ["attacker@example.com"],
        myStatus,
      },
    ],
  };
}

/**
 * "Invitation:" (or another ASCII prefix), a run of `gap` (space or tab),
 * "a", U+2028, "b". Raw header length is exactly the Gmail cap.
 */
function attackSubject(
  prefix = "Invitation:",
  gap: " " | "\t" = " ",
): string {
  const fixed =
    prefix.length + 1 + ENCODED_LINE_SEPARATOR.length + 1;
  const gaps = GMAIL_SUBJECT_CAP - fixed;
  assert.ok(gaps > 100, `prefix leaves only ${gaps} gap characters`);
  const decoded =
    prefix + gap.repeat(gaps) + "a" + LINE_SEPARATOR + "b";
  const raw =
    prefix + gap.repeat(gaps) + "a" + ENCODED_LINE_SEPARATOR + "b";
  assert.equal(raw.length, GMAIL_SUBJECT_CAP);
  return decoded;
}

function item(subject: string, id = "msg-1"): GeminiTriageItem {
  return {
    id,
    fromEmail: "attacker@example.com",
    fromName: "Ada Attacker",
    subject,
    snippet: "see you there",
    receivedAt: "2026-11-28T12:00:00.000Z",
  };
}

async function triage(
  subject: string,
  personal: PersonalContext | null,
) {
  return classifyInboxWithAssistant(
    "victim@example.com",
    [item(subject)],
    null,
    () => null,
    classifyMessage,
    { personal: personal ?? undefined, geminiEnabled: false },
  );
}

let failures = 0;
function check(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`  ok   ${name}`);
    })
    .catch((e) => {
      failures += 1;
      console.error(
        `  FAIL ${name}\n       ${e instanceof Error ? e.message : e}`,
      );
    });
}

console.log("invitation subject backtracking");

await check(
  "a real invite still matches an upcoming event and reports the RSVP",
  () => {
    const open = inviteSignals(
      calendar(),
      "Invitation: Quarterly planning @ Room 4",
    );
    assert.equal(open?.event.id, "evt-planning");
    assert.equal(open?.answered, false);

    const updated = inviteSignals(
      calendar("accepted"),
      "Updated invitation: Quarterly planning @ Room 4",
    );
    assert.equal(updated?.event.id, "evt-planning");
    assert.equal(updated?.answered, true);
  },
);

await check(
  "grading a real invite still short-circuits to the RSVP card",
  async () => {
    const decisions = await triage(
      "Invitation: Quarterly planning @ Room 4",
      calendar(),
    );
    const result = decisions.get("msg-1");
    assert.ok(result);
    assert.equal(result.action, "act_today");
    assert.equal(result.debug.ruleId, "invite-needs-rsvp");
    assert.equal(result.source, "rules");
  },
);

await check(
  "no calendar events skips the subject match",
  () => {
    const started = performance.now();
    const match = inviteSignals(
      { ...calendar(), events: [] },
      attackSubject(),
    );
    const elapsed = performance.now() - started;
    assert.equal(match, null);
    assert.ok(
      elapsed < MATCH_BUDGET_MS,
      `empty calendar took ${elapsed.toFixed(0)}ms`,
    );
  },
);

await check(
  "Gmail-max subject of Invitation, spaces, U+2028 does not stall inviteSignals",
  () => {
    const subject = attackSubject("Invitation:", " ");
    const started = performance.now();
    const match = inviteSignals(calendar(), subject);
    const elapsed = performance.now() - started;
    assert.equal(match, null);
    assert.ok(
      elapsed < MATCH_BUDGET_MS,
      `space subject (${subject.length} chars) took ${elapsed.toFixed(0)}ms`,
    );
  },
);

await check(
  "tabs in the gap stall the same match",
  () => {
    const subject = attackSubject("Invitation:", "\t");
    const started = performance.now();
    const match = inviteSignals(calendar(), subject);
    const elapsed = performance.now() - started;
    assert.equal(match, null);
    assert.ok(
      elapsed < MATCH_BUDGET_MS,
      `tab subject (${subject.length} chars) took ${elapsed.toFixed(0)}ms`,
    );
  },
);

await check(
  "an Updated invitation prefix stalls the same match",
  () => {
    const subject = attackSubject("Updated invitation:", " ");
    const started = performance.now();
    const match = inviteSignals(calendar(), subject);
    const elapsed = performance.now() - started;
    assert.equal(match, null);
    assert.ok(
      elapsed < MATCH_BUDGET_MS,
      `updated subject (${subject.length} chars) took ${elapsed.toFixed(0)}ms`,
    );
  },
);

await check(
  "inbox grading runs that subject match before any decision cache",
  async () => {
    const subject = attackSubject();
    const started = performance.now();
    const decisions = await triage(subject, calendar());
    const elapsed = performance.now() - started;
    const result = decisions.get("msg-1");
    assert.ok(result, "grading produced no decision");
    assert.notEqual(result.debug.ruleId, "invite-needs-rsvp");
    assert.notEqual(result.debug.ruleId, "invite-answered");
    assert.ok(
      elapsed < TRIAGE_BUDGET_MS,
      `classifyInboxWithAssistant took ${elapsed.toFixed(0)}ms`,
    );
  },
);

await check(
  "a graded attack subject is still slow on the next load",
  async () => {
    const subject = attackSubject();
    await triage(subject, calendar());
    const started = performance.now();
    const decisions = await triage(subject, calendar());
    const elapsed = performance.now() - started;
    assert.ok(decisions.get("msg-1"));
    assert.ok(
      elapsed < TRIAGE_BUDGET_MS,
      `second load took ${elapsed.toFixed(0)}ms`,
    );
  },
);

if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
