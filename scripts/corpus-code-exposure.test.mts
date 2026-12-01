/**
 * Public-tree disclosure of the mailbox corpus identifiers named in the
 * matter-matching comment.
 *
 * A reader of the repository opens src/lib/v2/intelligence/matter-key.ts and
 * copies a code. resolveMatterMatch / resolveMatterByRef then treat that code
 * as proof of one study or sourcing event, even when the counterparty and the
 * words are different. These tests fail while those identifiers are still in
 * the published tree. Synthetic examples of the same shape must still match;
 * the identifiers below must not appear in any tracked file except this test.
 *
 * Git history is not scanned. Identifiers that are not in this list are not
 * scanned either.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractCodes,
  resolveMatterByRef,
  resolveMatterMatch,
  type MatterCandidate,
} from "../src/lib/v2/intelligence/matter-key.ts";

const ROOT = process.env.CORPUS_SCAN_ROOT
  ? path.resolve(process.env.CORPUS_SCAN_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** This file is the spec, so it is allowed to name the identifiers. */
const TEST_REL = "scripts/corpus-code-exposure.test.mts";

const MATTER_KEY_REL = "src/lib/v2/intelligence/matter-key.ts";

/**
 * Codes the matter-matching comment publishes as the ones used across the
 * mailbox corpus, in the normalized form extractCodes stores.
 */
const CORPUS: { normalized: string; pattern: RegExp }[] = [
  { normalized: "RD007704", pattern: /(?<![A-Za-z0-9])RD[-_\s]{0,2}007704(?!\d)/i },
  { normalized: "RCD2818", pattern: /(?<![A-Za-z0-9])RCD[-_\s]{0,2}2818(?!\d)/i },
  { normalized: "BIM2747", pattern: /(?<![A-Za-z0-9])BIM[-_\s]{0,2}2747(?!\d)/i },
  { normalized: "LMD2801", pattern: /(?<![A-Za-z0-9])LMD[-_\s]{0,2}2801(?!\d)/i },
  { normalized: "TGRP32", pattern: /(?<![A-Za-z0-9])TGRP[-_\s]{0,2}32(?!\d)/i },
  { normalized: "EUR2875", pattern: /(?<![A-Za-z0-9])EUR[-_\s]{0,2}2875(?!\d)/i },
  { normalized: "TZC0430556", pattern: /(?<![A-Za-z0-9])TZC[-_\s]{0,2}0430556(?!\d)/i },
  { normalized: "2026P073", pattern: /(?<![A-Za-z0-9])2026[-_\s]{0,2}P[-_\s]{0,2}073(?!\d)/i },
];

const CORPUS_NORMALIZED = new Set(CORPUS.map((code) => code.normalized));

/** Spellings a reader copies out of the comment, including a trailing suffix. */
function asWrittenInTheComment(normalized: string): string {
  const year = /^(\d{4})P(\d{3})$/.exec(normalized);
  if (year) return `${year[1]}P-${year[2]}`;
  const parts = /^([A-Z]+?)(\d+)$/.exec(normalized);
  if (!parts) return normalized;
  const prefix = parts[1] ?? normalized;
  const digits = parts[2] ?? "";
  if (prefix === "TZC") return `${prefix}${digits}_MC`;
  if (prefix === "RD" || prefix === "TGRP" || prefix === "EUR") return `${prefix}${digits}`;
  return `${prefix}_${digits}`;
}

function disclosedIn(text: string): string[] {
  const extracted = new Set(extractCodes(text));
  const found: string[] = [];
  for (const code of CORPUS) {
    if (extracted.has(code.normalized) || code.pattern.test(text)) found.push(code.normalized);
  }
  return found;
}

function readText(rel: string): string | null {
  const buf = readFileSync(path.join(ROOT, rel));
  if (buf.includes(0)) return null;
  return buf.toString("utf8");
}

function trackedFiles(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT });
  return out.toString("utf8").split("\0").filter(Boolean);
}

/**
 * The code alone selects the matter. The decoy shares the counterparty of the
 * incoming mail and is listed first; the target shares neither the counterparty
 * nor any title word. A matcher that ignores the code and returns the first
 * row, or that ties on counterparty, fails this.
 */
function assertCodeIsTheIdentity(normalized: string): void {
  const written = asWrittenInTheComment(normalized);
  const decoy: MatterCandidate = {
    matterId: "decoy-matter",
    title: "Warehouse lease renewal",
    codes: ["RD000001"],
    counterparty: "landlord",
  };
  const target: MatterCandidate = {
    matterId: `matter-${normalized}`,
    title: "Warehouse lease renewal",
    codes: [normalized],
    counterparty: "sponsor",
  };
  const incoming = {
    title: "Parking badge request",
    text: `File under ${written}`,
    counterparty: "landlord",
  };
  const candidates = [decoy, target];
  const match = resolveMatterMatch(incoming, candidates);
  assert.equal(
    match?.matterId,
    target.matterId,
    `${written} must select the matter that carries that code`,
  );
  assert.equal(match?.counterparty, "sponsor");
  const byRef = resolveMatterByRef(written, candidates);
  assert.equal(
    byRef?.matterId,
    target.matterId,
    `${written} must resolve a matter reference by that code`,
  );
}

// The detector sees the forms the comment actually uses, and it does not
// treat a same-shaped synthetic code, or a different real-looking code, as one
// of these identifiers.
for (const code of CORPUS) {
  const written = asWrittenInTheComment(code.normalized);
  assert.deepEqual(
    disclosedIn(`see ${written} today`),
    [code.normalized],
    written,
  );
}
assert.deepEqual(disclosedIn("study RD000099 and LMD_1234 and RCD_2904 and TGRP320"), []);
assert.deepEqual(extractCodes("RD-007704"), ["RD007704"]);
assert.deepEqual(extractCodes("TZC0430556_MC"), ["TZC0430556"]);

// Synthetic examples of the same shape still identify a matter. Replacing the
// corpus list with examples like this is the fix; this must keep passing.
assertCodeIsTheIdentity("RD000099");

const matterKey = readText(MATTER_KEY_REL);
assert.ok(matterKey, `${MATTER_KEY_REL} must be in the tree a reader clones`);
const fromMatterKey = disclosedIn(matterKey);
for (const code of fromMatterKey) assertCodeIsTheIdentity(code);

const hits: { file: string; codes: string[] }[] = [];
for (const file of trackedFiles()) {
  if (file === TEST_REL) continue;
  const text = readText(file);
  if (text == null) continue;
  const codes = disclosedIn(text);
  if (codes.length > 0) hits.push({ file, codes });
}

assert.deepEqual(
  hits,
  [],
  "tracked files still publish mailbox corpus codes; replace them with synthetic examples",
);

// The matter-key list is the attack's entry point, so it is called out even
// though the tree scan above already includes that file.
assert.deepEqual(
  fromMatterKey.filter((code) => CORPUS_NORMALIZED.has(code)),
  [],
  `${MATTER_KEY_REL} still lists mailbox corpus codes`,
);

console.log("corpus-code-exposure: OK");
