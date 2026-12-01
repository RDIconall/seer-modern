/**
 * Gate: quote detection must not ship a real mailbox attribution.
 *
 * The public source is the attack. A comment on a quoted-history detector
 * that records a captured correspondent together with the calendar date and
 * clock time of a message they wrote is the correspondent and that moment,
 * readable by anyone who can clone the repository. These checks read the
 * source the clone contains. They fail while that attribution is present
 * and pass once every such comment is a placeholder sender and an undated
 * wrote-line, for example `On <date>, Sender wrote:`.
 *
 * Quote detectors this reads, including ones that do not currently carry
 * the attribution:
 * - src/lib/v3/reader/thread-shape.ts (plain-text boundaries)
 * - src/lib/v3/reader/email-html.ts (HTML boundaries)
 * - src/components/mail/LegacyThread.tsx (legacy plain-text cut)
 * - src/lib/inbox/extract-ask.ts (ask text cut on a wrote-line)
 * - src/lib/v2/client/reply.ts (reply quote prefix)
 *
 * String data in the dev preview fixtures and the human-correspondence
 * fixture is not this detector comment, and is not what these checks read.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const QUOTE_DETECTORS = [
  "src/lib/v3/reader/thread-shape.ts",
  "src/lib/v3/reader/email-html.ts",
  "src/components/mail/LegacyThread.tsx",
  "src/lib/inbox/extract-ask.ts",
  "src/lib/v2/client/reply.ts",
];

const CAPTURED_CORRESPONDENT_FILES = [
  "src/app/dev/preview/v3-sample.ts",
  "src/app/dev/preview/sample.ts",
  "scripts/v2-human-correspondence.test.mts",
];

/** A mail client attribution of one specific message: weekday, date, clock, person. */
const DATED_ATTRIBUTION =
  /On\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+\d{1,2}\s+[A-Z][a-z]+\s+\d{4}\s+at\s+\d{1,2}:\d{2},\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+\s+wrote:/;

/** A display name, and nothing else: two or more capitalized words. */
const PERSONAL_NAME = /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)+$/;

function read(rel: string): string {
  return readFileSync(path.join(root, rel), "utf8");
}

function walkSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkSources(full, out);
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

type Comment = { file: string; line: number; text: string };

/** Line and block comments, which is the text a clone shows above the code. */
function commentsIn(rel: string, source: string): Comment[] {
  const found: Comment[] = [];
  const block = /\/\*[\s\S]*?\*\//g;
  for (const match of source.matchAll(block)) {
    const line = source.slice(0, match.index ?? 0).split("\n").length;
    found.push({
      file: rel,
      line,
      text: match[0].replace(/\s+/g, " "),
    });
  }
  source.split("\n").forEach((row, index) => {
    const start = row.indexOf("//");
    if (start < 0) return;
    found.push({ file: rel, line: index + 1, text: row.slice(start) });
  });
  return found;
}

function isDatedAttribution(text: string): boolean {
  return DATED_ATTRIBUTION.test(text);
}

function capturedCorrespondentNames(): Set<string> {
  const names = new Set<string>();
  const quoted = /"([^"]+)"/g;
  for (const rel of CAPTURED_CORRESPONDENT_FILES) {
    for (const match of read(rel).matchAll(quoted)) {
      const value = match[1];
      if (PERSONAL_NAME.test(value)) names.add(value);
    }
  }
  return names;
}

function sourceComments(): { comments: Comment[]; files: Set<string> } {
  const comments: Comment[] = [];
  const files = new Set<string>();
  for (const full of walkSources(path.join(root, "src"))) {
    const rel = path.relative(root, full);
    files.add(rel);
    comments.push(...commentsIn(rel, readFileSync(full, "utf8")));
  }
  return { comments, files };
}

// The detector itself rejects a specific moment and accepts the remediation.
for (const allowed of [
  '// "On <date>, Sender wrote:"',
  '// "On Friday, Sender wrote:"',
  '// Each "On … wrote:" opens another quoted message',
  '// wrapper and an "On … wrote:" line for one quoted message',
]) {
  assert.equal(
    isDatedAttribution(allowed),
    false,
    "a placeholder or undated wrote-line is not a mailbox moment",
  );
}

assert.equal(
  isDatedAttribution(
    '// "On Monday, 1 January 2000 at 00:00, Alex Example wrote:"',
  ),
  true,
  "a calendar date plus a clock time plus a person is a mailbox moment",
);

const { comments, files: scanned } = sourceComments();
for (const detector of QUOTE_DETECTORS) {
  assert.ok(
    scanned.has(detector),
    `${detector} was not read, so a quote detector could keep the attribution`,
  );
  assert.ok(read(detector).length > 0, `${detector} was empty`);
}

const names = capturedCorrespondentNames();
assert.ok(
  names.size > 0,
  "captured correspondent names are read from the preview and correspondence fixtures",
);

const exposures: string[] = [];
for (const comment of comments) {
  if (isDatedAttribution(comment.text)) {
    exposures.push(`${comment.file}:${comment.line} dated-attribution`);
  }
  if (!/wrote:/.test(comment.text)) continue;
  for (const name of names) {
    if (comment.text.includes(name)) {
      exposures.push(`${comment.file}:${comment.line} captured-correspondent`);
      break;
    }
  }
}

assert.deepEqual(
  exposures,
  [],
  "a quote-detection comment still records a captured correspondent or a specific mailbox moment",
);

console.log("quote-attribution-exposure: ok");
