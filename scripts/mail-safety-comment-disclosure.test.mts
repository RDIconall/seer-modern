/**
 * Spec for the family-referral quote kept in the public tree.
 *
 * An unauthenticated reader of the repository can open the personal-letter
 * check and the fixtures that repeat its motivating example. These markers are
 * that letter: the greeting that names the family relationship, the subject,
 * the sender, the continuation, and the attachment name. They must not survive
 * in any tracked file other than this test.
 *
 * This file is expected to fail until those copies are rewritten with a
 * fictional greeting. Git history is not scanned; rewriting the working tree
 * does not purge older blobs or the commit that introduced the quote.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const self = path
  .relative(root, fileURLToPath(import.meta.url))
  .split(path.sep)
  .join("/");

/**
 * Distinctive wording of the one real referral. Generic words such as
 * "family friend" are not included: a fictional comment may still describe
 * the rule without quoting the letter.
 */
const MARKERS = [
  "this is rachel's dad",
  "resume of a friend's niece",
  "resume of my friend's niece",
  "samir was telling me",
  "sadanand palekar",
  "zaina sen",
  "spalekar@gmail.com",
];

/** Comment markers and line wraps must not hide a quote split across lines. */
function flatten(source: string): string {
  return source
    .replace(/\r\n/g, "\n")
    .replace(/[’‘]/g, "'")
    .replace(/^[ \t]*\*[ \t]?/gm, " ")
    .replace(/\/\//g, " ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "buffer",
  });
  return out
    .toString("utf8")
    .split("\0")
    .filter((file) => file.length > 0 && file !== self);
}

const hits: string[] = [];
for (const file of trackedFiles()) {
  const raw = readFileSync(path.join(root, file));
  if (raw.includes(0)) continue;
  const text = flatten(raw.toString("utf8"));
  for (const marker of MARKERS) {
    if (text.includes(marker)) hits.push(`${file}: ${marker}`);
  }
}

assert.deepEqual(
  hits,
  [],
  "tracked source still contains the real family referral",
);

console.log("mail-safety-comment-disclosure: OK");
