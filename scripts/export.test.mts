import assert from "node:assert/strict";
import { buildExportRows, toCsv } from "../src/lib/inbox/export.ts";
import type { Brief } from "../src/lib/inbox/matters.ts";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures += 1;
    console.error(`  FAIL ${name}\n       ${e instanceof Error ? e.message : e}`);
  }
}

const brief = {
  builtAt: "2026-08-09T12:00:00Z",
  summary: "",
  functions: ["sales", "quality"],
  matters: [
    {
      id: "m1",
      title: "Northwind anti-TPO pricing",
      category: "read",
      orgUnit: "sales — new requests",
      people: [],
      narrative: "Northwind is waiting on pricing.",
      nextAction: "Send pricing",
      owner: "you",
      urgency: 3,
      emails: [
        {
          id: "e1",
          threadId: "t1",
          from: "Anna Northwind",
          fromEmail: "anna@northwind.com",
          subject: "Pricing request — anti-TPO study",
          line: "Anna Northwind — pricing for anti-TPO",
          suggestion: "Send pricing",
          at: "2026-08-08T10:00:00Z",
          count: 3,
        },
      ],
      emailIds: ["e0", "e1", "e2"],
      threadIds: ["t1"],
      updatedAt: "2026-08-09T12:00:00Z",
    },
  ],
  pinned: [],
  headlines: [],
  headlineIds: [{ id: "d1", threadId: "t9" }],
  filed: [
    {
      emailId: "f1",
      threadId: "t5",
      orgUnit: "quality — SOPs",
      fromName: "Audit Team",
      fromEmail: "audit@lab.com",
      subject: "Invoice 4471 for the Q2 audit",
      known: true,
      line: "Receipt for the audit fee",
      suggestion: "Keep as record",
      count: 2,
      at: "2026-08-07T09:00:00Z",
    },
  ],
  digest: {
    summary: "",
    themes: [
      {
        theme: "Slack notifications",
        line: "40 messages, none ask you for anything.",
        emailIds: ["d1"],
        items: [
          {
            id: "d1",
            threadId: "t9",
            fromName: "Slack",
            fromEmail: "notifications@slack.com",
            subject: "You were mentioned in #general",
            line: "Someone mentioned you in #general",
            at: "2026-08-09T08:00:00Z",
          },
        ],
      },
    ],
  },
} as unknown as Brief;

console.log("inbox export");

check("every placement appears, one row per conversation", () => {
  const rows = buildExportRows(brief, {
    e1: { disposition: "matter", owner: "you" },
    f1: { disposition: "record", owner: "nobody" },
    d1: { disposition: "disposable", owner: "nobody" },
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((r) => r.placement),
    ["Atlas — matter", "Triage — close out", "Triage — delete"],
  );
});

check("a matter row carries its title, function and message count", () => {
  const row = buildExportRows(brief)[0];
  assert.equal(row.group, "Northwind anti-TPO pricing");
  assert.equal(row.category, "sales");
  assert.equal(row.orgUnit, "sales — new requests");
  assert.equal(row.messages, 3);
  assert.equal(row.threadId, "t1");
});

check("a filed record rolls up to its function", () => {
  const row = buildExportRows(brief)[1];
  assert.equal(row.category, "quality");
  assert.equal(row.messages, 2);
});

check("a delete row names its digest category", () => {
  const row = buildExportRows(brief)[2];
  assert.equal(row.group, "Slack notifications");
  assert.equal(row.nextAction, "Delete");
});

check("every row carries the native from name, from email and subject", () => {
  const rows = buildExportRows(brief);
  const [matter, record, del] = rows;

  assert.equal(matter.fromName, "Anna Northwind");
  assert.equal(matter.fromEmail, "anna@northwind.com");
  assert.equal(matter.subject, "Pricing request — anti-TPO study");

  assert.equal(record.fromName, "Audit Team");
  assert.equal(record.fromEmail, "audit@lab.com");
  assert.equal(record.subject, "Invoice 4471 for the Q2 audit");

  // The explicit gap the CEO flagged: a Triage delete row must still have
  // the native sender and subject, not just the AI summary line.
  assert.equal(del.fromName, "Slack");
  assert.equal(del.fromEmail, "notifications@slack.com");
  assert.equal(del.subject, "You were mentioned in #general");
});

check("the CSV header names the native columns", () => {
  const csv = toCsv(buildExportRows(brief));
  const header = csv.split("\r\n")[0];
  assert.ok(header.includes("From name"));
  assert.ok(header.includes("From email"));
  assert.ok(header.includes("Subject"));
});

check("the relationship floor is visible: a known sender exports as yes", () => {
  const rows = buildExportRows(brief);
  assert.equal(rows[1].knownSender, "yes"); // the filed record from a contact
  assert.equal(rows[2].knownSender, "");
  const header = toCsv(rows).split("\r\n")[0];
  assert.ok(header.includes("Known sender"));
});

check("the deep read's verdict is carried through", () => {
  const rows = buildExportRows(brief, {
    e1: { disposition: "matter" },
    d1: { disposition: "disposable" },
  });
  assert.equal(rows[0].disposition, "matter");
  assert.equal(rows[2].disposition, "disposable");
});

check("commas and quotes in a summary cannot break the CSV", () => {
  const csv = toCsv([
    {
      placement: "Atlas — matter",
      group: 'He said "yes", then left',
      category: "sales",
      orgUnit: "sales",
      subUnit: "",
      fromName: "A, B",
      fromEmail: "a@x.com",
      subject: "Q2, revisited",
      summary: "line one\nline two",
      knownSender: "",
      nextAction: "",
      disposition: "",
      owner: "",
      messages: 1,
      lastAt: "",
      threadId: "t1",
      messageId: "m1",
    },
  ]);
  const [header, row] = csv.split("\r\n");
  assert.ok(header.startsWith("Placement,"));
  assert.ok(row.includes('"He said ""yes"", then left"'));
  assert.ok(row.includes('"A, B"'));
  assert.ok(row.includes('"line one\nline two"'));
});

if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall passed");
