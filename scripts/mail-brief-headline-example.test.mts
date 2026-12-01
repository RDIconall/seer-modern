/**
 * The mail-brief sources are published with the repository. The headline
 * helper's example, and every other copy of that same person, must not name
 * them or their employer.
 *
 * This fails while those copies remain. It passes once they are replaced
 * with a fictional name and company.
 *
 * Run: npx tsx scripts/mail-brief-headline-example.test.mts
 *
 * Git history is not scanned. A worktree edit does not rewrite published
 * commits, so this does not clear a name that is only in an old commit message.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const self = relative(root, new URL(import.meta.url).pathname);

/** The person named in the headline example, in either directory order. */
const PERSON = /guttormsen,\s*ajda|ajda\s+guttormsen/i;

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  "dist",
  "coverage",
]);

function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    const info = statSync(path);
    if (info.isDirectory()) found.push(...filesUnder(path));
    else if (info.isFile()) found.push(path);
  }
  return found;
}

function headlineComment(source: string): string | null {
  const at = source.search(/function headline\s*\(/);
  if (at < 0) return null;
  const before = source.slice(0, at);
  const comments = before.match(/\/\*\*[\s\S]*?\*\//g);
  return comments?.at(-1) ?? null;
}

const mattersPath = join(root, "src/lib/inbox/matters.ts");
const matters = readFileSync(mattersPath, "utf8");
const comment = headlineComment(matters);

if (comment) {
  assert.doesNotMatch(
    comment,
    PERSON,
    "headline() example names a real person",
  );
  assert.doesNotMatch(
    comment,
    /from Abbott/i,
    "headline() example names that person's employer",
  );
}

const hits: string[] = [];
for (const path of filesUnder(root)) {
  const rel = relative(root, path);
  if (rel === self) continue;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    continue;
  }
  if (text.includes("\0")) continue;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (PERSON.test(lines[i])) hits.push(`${rel}:${i + 1}`);
  }
}

assert.deepEqual(
  hits,
  [],
  `published tree still names the person:\n${hits.join("\n")}`,
);

console.log("mail-brief-headline-example: ok");
