/**
 * Gate: public source illustrations must not name a real person's mailbox.
 *
 * A reader of the repository sees comment text as stored, including the
 * example on the mail-reading address formatter and the example on the
 * matter-naming helper. Those illustrations may use a fictional person
 * (a display name that contains an obvious placeholder token) and a
 * documentation domain (example.com, example.org, example.net). A named
 * mailbox at any other domain, and the same display name repeated anywhere
 * under src/, fails this gate.
 *
 * This file fails while that exposure is still in the tree.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const DOCUMENTATION_DOMAIN = /^(?:.+\.)?example\.(?:com|org|net)$/i;
const FICTIONAL_TOKEN = new Set([
  "example",
  "doe",
  "sample",
  "placeholder",
  "person",
  "user",
  "fictional",
]);
const ROLE_LOCAL = new Set([
  "noreply",
  "no-reply",
  "notifications",
  "notification",
  "info",
  "support",
  "admin",
  "postmaster",
  "mailer",
  "bounce",
  "you",
  "user",
  "name",
  "someone",
  "person",
  "contact",
  "example",
  "test",
  "billing",
  "alerts",
  "alert",
  "notify",
  "donotreply",
  "do-not-reply",
]);

function properNames(text: string): string[] {
  return text.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3}\b/g) ?? [];
}

const ILLUSTRATIONS: ReadonlyArray<readonly [string, string]> = [
  ["src/lib/v2/intelligence/model.ts", "function addressLine"],
  ["src/lib/v2/intelligence/matter-key.ts", "function matterNameFrom"],
];

type Mailbox = {
  name: string;
  local: string;
  domain: string;
  index: number;
};

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function mailboxesIn(text: string): Mailbox[] {
  const namedMailbox =
    /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})\s*<\s*([A-Za-z0-9._%+-]+)@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>/g;
  const found: Mailbox[] = [];
  for (const match of text.matchAll(namedMailbox)) {
    const local = match[2].toLowerCase();
    const domain = match[3];
    if (ROLE_LOCAL.has(local)) continue;
    if (DOCUMENTATION_DOMAIN.test(domain)) continue;
    found.push({
      name: match[1],
      local,
      domain,
      index: match.index ?? 0,
    });
  }
  return found;
}

function namesAreFictional(text: string): boolean {
  return properNames(text).every((name) =>
    name.split(/\s+/).some((word) => FICTIONAL_TOKEN.has(word.toLowerCase())),
  );
}

/**
 * The comment touching the declaration. Whitespace and one leading `export`
 * may sit between the comment and `signature`.
 */
function commentImmediatelyBefore(source: string, signature: string): string {
  const at = source.indexOf(signature);
  assert.ok(at > 0, `missing ${signature}`);
  const prefix = source.slice(0, at).replace(/\s+$/u, "");
  const declStart = /\bexport$/.test(prefix) ? prefix.length - "export".length : at;
  const trimmed = source.slice(0, declStart).replace(/\s+$/u, "");
  if (trimmed.endsWith("*/")) {
    const start = trimmed.lastIndexOf("/*");
    assert.ok(start >= 0, `unopened comment before ${signature}`);
    return trimmed.slice(start);
  }
  const lines = trimmed.split("\n");
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*\/\//.test(lines[i])) kept.push(lines[i]);
    else break;
  }
  return kept.reverse().join("\n");
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git" || entry === ".next") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(?:ts|tsx|mts|js|jsx)$/.test(entry)) out.push(full);
  }
}

function linesContaining(text: string, needle: string): number[] {
  const lines: number[] = [];
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i++) {
    if (parts[i].includes(needle)) lines.push(i + 1);
  }
  return lines;
}

// Detector: a documentation-domain illustration is not a leaked mailbox.
{
  const safe = `/** "Alex Example <alex@example.com>" — what a paste would show. */\nfunction addressLine(`;
  assert.equal(mailboxesIn(safe).length, 0);
  assert.equal(
    namesAreFictional(commentImmediatelyBefore(safe, "function addressLine")),
    true,
  );
  assert.equal(DOCUMENTATION_DOMAIN.test("mail.example.org"), true);
}

// Detector: a role address is not a named person's mailbox.
{
  const role = `/** "Mail Robot <notifications@sensitive.example>" */`;
  assert.equal(mailboxesIn(role).length, 0);
}

// Detector: a two-word name at a non-documentation domain is a leak, and so is
// an illustration that uses that shape without a placeholder token.
{
  const leaked = `/** "Jordan Quinn <jordan@sensitive.example>" — what a paste would show. */\nfunction addressLine(`;
  const found = mailboxesIn(leaked);
  assert.equal(found.length, 1);
  assert.equal(lineOf(leaked, found[0].index), 1);
  assert.equal(namesAreFictional(commentImmediatelyBefore(leaked, "function addressLine")), false);
  const matter = `/**\n * by Jordan Quinn" describes a notification, not a concern.\n */\nexport function matterNameFrom(`;
  assert.equal(
    namesAreFictional(commentImmediatelyBefore(matter, "function matterNameFrom")),
    false,
  );
  const fixedMatter = `/**\n * by Alex Example" describes a notification, not a concern.\n */\nexport function matterNameFrom(`;
  assert.equal(
    namesAreFictional(commentImmediatelyBefore(fixedMatter, "function matterNameFrom")),
    true,
  );
}

const sources = new Map<string, string>();
const srcDir = path.join(ROOT, "src");
for (const file of (() => {
  const found: string[] = [];
  walk(srcDir, found);
  return found;
})()) {
  sources.set(path.relative(ROOT, file), readFileSync(file, "utf8"));
}

const problems: string[] = [];
for (const [rel, text] of sources) {
  for (const box of mailboxesIn(text)) {
    problems.push(`mailbox ${rel}:${lineOf(text, box.index)}`);
    for (const [otherRel, otherText] of sources) {
      for (const line of linesContaining(otherText, box.name)) {
        const loc = `name ${otherRel}:${line}`;
        if (!problems.includes(loc)) problems.push(loc);
      }
    }
  }
}

for (const [rel, signature] of ILLUSTRATIONS) {
  const text = sources.get(rel);
  assert.ok(text, rel);
  const comment = commentImmediatelyBefore(text, signature);
  if (!namesAreFictional(comment)) {
    const at = text.indexOf(signature);
    problems.push(`illustration ${rel}:${lineOf(text, text.lastIndexOf("/*", at))}`);
  }
}

assert.deepEqual(
  problems,
  [],
  "source illustrations still expose a named mailbox; use a fictional name and a documentation domain",
);

console.log("v2-comment-mailbox-exposure: ok");
