/**
 * The contact-display examples are part of the published tree. This repository
 * is public, so a reader with no account can open those files and use the
 * quoted credential example as a contact name.
 *
 * These assertions fail while that physician's name is still in the tree.
 * They pass once every published copy is replaced with a fictional name.
 * The formatter must still leave a credential suffix unflipped.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { personName } from "../src/lib/v2/view/person-name.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const self = path.relative(root, fileURLToPath(import.meta.url));

/** Surname of the physician used as the credential example. */
const PHYSICIAN_SURNAME = "Samoszuk";

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

function readTracked(file: string): string | null {
  const text = readFileSync(path.join(root, file));
  if (text.includes(0)) return null;
  return text.toString("utf8");
}

function quotedExamples(source: string): string[] {
  return [...source.matchAll(/"([^"]*)"/g)].map((match) =>
    match[1].replace(/\s*\n\s*\*?\s*/g, " ").replace(/\s+/g, " ").trim(),
  );
}

function isCredentialExample(example: string): boolean {
  const parts = example.split(",");
  if (parts.length !== 2) return false;
  const tail = parts[1].trim();
  if (!tail) return false;
  return tail.split(/\s+/).every((word) => /^m\.?d\.?$/i.test(word));
}

// A fictional credential must survive unchanged. This holds before and after
// the real example is replaced, so the fix cannot be "stop handling suffixes".
assert.equal(personName("Alex Rivera, M.D."), "Alex Rivera, M.D.");
assert.equal(personName("Rivera, M.D."), "Rivera, M.D.");

const formatter = readTracked("src/lib/v2/view/person-name.ts");
assert.ok(formatter, "contact display helper is in the published tree");
const examples = quotedExamples(formatter).filter(isCredentialExample);
assert.ok(
  examples.length > 0,
  "the helper must keep a quoted credential example of a name that is not flipped",
);

for (const example of examples) {
  const shown = personName(example);
  assert.equal(
    shown,
    example,
    "a directory credential example is a contact display, and it must not be flipped",
  );
  assert.equal(
    shown.toLowerCase().includes(PHYSICIAN_SURNAME.toLowerCase()),
    false,
    "the published credential example still displays the real physician",
  );
}

const published: string[] = [];
for (const file of trackedFiles()) {
  if (file === self) continue;
  const text = readTracked(file);
  if (text === null) continue;
  if (text.toLowerCase().includes(PHYSICIAN_SURNAME.toLowerCase())) {
    published.push(file);
  }
}

assert.deepEqual(
  published,
  [],
  "the physician surname is still readable in the published tree",
);

console.log("contact-name-disclosure: ok");
