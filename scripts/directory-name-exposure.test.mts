/**
 * Spec for directory identities committed in a public tree.
 *
 * The contact-name cases, and the same identities copied into comments,
 * preview fixtures, and other tests, are readable by anyone who can fetch
 * the repository. No account is required. These assertions fail while any
 * tracked file other than this spec still contains one of those identities,
 * and they pass once each one has been replaced with an invented example.
 *
 * This file is the denylist, so the scan skips it. Deleting this file is not
 * a fix.
 *
 * Left untested, on purpose:
 * - The desk owner's own name and the allowlist mailbox in src/lib/auth/org.ts.
 *   That is a separate exposure, and this spec does not repeat that address.
 * - Pedagogical placeholders already in the contact-name cases: John Smith,
 *   Jane Doe, Ann Lee, plus May Yau and Alice Example.
 * - Story characters on lumos.com in scripts/v3-thread-shape.test.mts
 *   (Priya Vance, Lara Bennett, Dan Rowe).
 * - claire@rditrials.com, used as a generic member of the organization domain
 *   in access tests, not as one of the directory cases.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(here), "..");
const self = path.relative(root, here).split(path.sep).join("/");

/**
 * Substrings matched case-insensitively. Each one is an identity taken from
 * the contact-name cases or from another committed copy of the same kind of
 * directory record (a full name, a credentialed name, or that person's
 * mailbox). Invented placeholders are not listed.
 */
const IDENTITIES = [
  "yasavul",
  "sousa gaspar",
  "raiane",
  "chronopoulos",
  "lauren d. wu",
  "wu, lauren",
  "hong, ray",
  "ray  l hong",
  "samoszuk",
  "kapoor",
  "sandy paige",
  "haarhoff",
  "ungewiß",
  "sandra@roche.com",
  "guttormsen",
  "amy staedtler",
  "jodi lorenz",
  "akhila kode",
  "rob ribelin",
  "renae pacha",
  "zeke misner",
  "robert acorn",
  "lucianne hill",
  "sadanand",
  "palekar",
  "spalekar@gmail.com",
  "zaina sen",
  "ej@rditrials.com",
  "ju dong yang",
  "rachel's dad",
  "samir was telling",
  "sravya buddha",
  "habib masso",
  "dirk weiss",
  "gj king",
];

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

function hitsIn(file: string, text: string): string[] {
  const haystack = text.toLowerCase();
  const found: string[] = [];
  for (const identity of IDENTITIES) {
    const needle = identity.toLowerCase();
    let from = 0;
    while (from < haystack.length) {
      const at = haystack.indexOf(needle, from);
      if (at < 0) break;
      const line = text.slice(0, at).split("\n").length;
      found.push(`${file}:${line}: ${identity}`);
      from = at + needle.length;
    }
  }
  return found;
}

const hits: string[] = [];
for (const file of trackedFiles()) {
  const absolute = path.join(root, file);
  const bytes = readFileSync(absolute);
  if (bytes.includes(0)) continue;
  hits.push(...hitsIn(file, bytes.toString("utf8")));
}

assert.ok(IDENTITIES.length > 0, "the denylist must name the identities under test");
assert.deepEqual(
  hits,
  [],
  "directory identities are still committed where a public clone can read them:\n" +
    hits.join("\n"),
);

console.log("directory-name-exposure: ok");
