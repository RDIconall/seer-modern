/**
 * Gate: conversations that are one request tie into one unit; things that
 * merely share a topic or a counterparty do NOT. Cases are taken verbatim from
 * the live run on the real inbox.
 */
import assert from "node:assert/strict";
import {
  extractCodes,
  counterpartyOf,
  matterNameFrom,
  ownTokens,
  resolveMatterMatch,
  type MatterCandidate,
} from "../src/lib/v2/intelligence/matter-key.ts";

// --- Code extraction (the strongest identity signal) ---
assert.deepEqual(extractCodes("Northwind study RD001234"), ["RD001234"]);
assert.deepEqual(extractCodes("RD 001234 testing schedule"), ["RD001234"]);
assert.deepEqual(extractCodes("RCD_1001 Transplant Drug Study"), ["RCD1001"]);
assert.ok(extractCodes("Event TZC0100200_MC negative samples").includes("TZC0100200"));
// Codes are normalized (separators stripped) so "2026P-001" and "2026P001" tie.
assert.ok(extractCodes("Contoso K2EDTA Whole Blood request 2026P-001").includes("2026P001"));
assert.deepEqual(extractCodes("Weekly shipping insights"), []);

// --- Counterparty from sender ---
assert.equal(counterpartyOf("elena@northwind.com", "rditrials.com"), "northwind");
assert.equal(counterpartyOf("global.mybuy@northwind.com", "rditrials.com"), "northwind");
assert.equal(counterpartyOf("vendor.portal@northwind.com", "rditrials.com"), "northwind");
assert.equal(counterpartyOf("avery@rditrials.com", "rditrials.com"), "internal");
assert.equal(counterpartyOf("someone@gmail.com", "rditrials.com"), "");

const northwind = (title: string, codes: string[] = []): MatterCandidate => ({
  matterId: `m-${title}`,
  title,
  codes,
  counterparty: "northwind",
});

// --- THE CASE: four Northwind Parkinson's conversations are ONE unit ---
{
  const existing = [northwind("Northwind Parkinson's Disease biomarker samples")];
  for (const title of [
    "Northwind Parkinson's Disease biomarkers quotation",
    "Northwind Parkinson's Disease biomarkers sourcing",
    "Northwind Parkinson's Disease RPC ART biomarkers collection",
  ]) {
    const match = resolveMatterMatch(
      { title, text: title, counterparty: "northwind" },
      existing,
    );
    assert.ok(match, `"${title}" must tie to the existing Parkinson's unit`);
    assert.equal(match?.matterId, existing[0].matterId);
  }
}

// --- Study code ties conversations even when the prose differs completely ---
{
  const existing = [northwind("Sample stability programme", ["RD001234"])];
  const match = resolveMatterMatch(
    {
      title: "Required retrofits for 3rd analyzer",
      text: "FW: RMS Amendment #01 to SOW #003 RD001234 Sample Stability",
      counterparty: "northwind",
    },
    existing,
  );
  assert.equal(match?.matterId, existing[0].matterId, "shared code must tie the work");
}

// --- GUARDRAIL: same counterparty, genuinely different requests stay apart ---
{
  const existing = [northwind("Northwind Parkinson's Disease biomarker samples")];
  for (const unrelated of [
    "Northwind Vitamin D2 sourcing",
    "Northwind HIV-1 serum request",
    "Northwind invoicing",
  ]) {
    const match = resolveMatterMatch(
      { title: unrelated, text: unrelated, counterparty: "northwind" },
      existing,
    );
    assert.equal(match, null, `"${unrelated}" must NOT merge into Parkinson's`);
  }
}

// --- A matter the user named themselves collects the work from every side ---
// The live run split the user's own "Canadian startup CRO monitoring lead"
// three ways because each counterparty created its own copy.
{
  const userMatter: MatterCandidate = {
    matterId: "m-user",
    title: "Canadian startup CRO monitoring lead",
    codes: [],
    counterparty: "sales — leads",
    userAuthored: true,
  };
  for (const counterparty of ["bluepeaklabs", "internal", ""]) {
    const match = resolveMatterMatch(
      {
        title: "Canadian startup CRO monitoring lead",
        text: "x",
        counterparty,
      },
      [userMatter],
    );
    assert.equal(
      match?.matterId,
      "m-user",
      `a user-named matter must collect work from ${counterparty || "unknown"}`,
    );
  }
}

// --- ...but a user-named matter still does not swallow different work ---
{
  const userMatter: MatterCandidate = {
    matterId: "m-user",
    title: "Canadian startup CRO monitoring lead",
    codes: [],
    counterparty: "sales — leads",
    userAuthored: true,
  };
  const match = resolveMatterMatch(
    { title: "Northwind invoicing query", text: "x", counterparty: "northwind" },
    [userMatter],
  );
  assert.equal(match, null, "a different request must not join a user matter");
}

// --- THE LIVE FAILURE: a vague name must never act as a tie -------------
// The model proposed "RDI engagement / Conall call" for four UNRELATED pieces
// of internal work (a call reschedule, a contractor agreement, a networking
// follow-up, a draft contract). Same counterparty + same vague words merged
// them into one matter. The user's own name, their company, and words that
// merely say people talked count for nothing.
{
  const own = ownTokens("conall@rditrials.com");
  const existing: MatterCandidate[] = [
    {
      matterId: "m-vague",
      title: "RDI engagement / Conall call",
      codes: [],
      counterparty: "internal",
    },
  ];
  const match = resolveMatterMatch(
    {
      title: "RDI engagement / Conall call",
      text: "Morgan drafted a contractor agreement and WO1 for the Trey Research work",
      counterparty: "internal",
      own,
    },
    existing,
  );
  assert.equal(
    match,
    null,
    "a name made of the user's own identity and talk-words must not tie work together",
  );
}

// ...while a name that shares REAL work vocabulary still ties.
{
  const own = ownTokens("conall@rditrials.com");
  const existing: MatterCandidate[] = [
    {
      matterId: "m-trey",
      title: "Trey Research contractor agreement",
      codes: [],
      counterparty: "internal",
    },
  ];
  const match = resolveMatterMatch(
    {
      title: "Trey Research contractor agreement WO1",
      text: "x",
      counterparty: "internal",
      own,
    },
    existing,
  );
  assert.equal(match?.matterId, "m-trey", "real shared work still ties");
}

// A vacuous model proposal is rejected and the name falls back to the work.
{
  const own = ownTokens("conall@rditrials.com");
  assert.equal(
    matterNameFrom(
      "RDI engagement / Conall call",
      "Re: ADLM Follow-Up – Draft Contract",
      "cobaltadvising",
      "Cobalt Advising sent RDI a draft consulting contract post-ADLM",
      own,
    ),
    "Cobaltadvising — ADLM Follow-Up – Draft Contract",
    "a relationship-shaped name is not a name; fall back to the work",
  );
  // A proposal that names actual work is kept, even when it mentions the user.
  assert.equal(
    matterNameFrom(
      "Cobalt Advising consulting contract",
      "Re: ADLM Follow-Up",
      "cobaltadvising",
      "x",
      own,
    ),
    "Cobalt Advising consulting contract",
  );
}

// --- GUARDRAIL: same words, different counterparty never merges ---
{
  const existing = [northwind("Anti-TPO sample request")];
  const match = resolveMatterMatch(
    { title: "Anti-TPO sample request", text: "x", counterparty: "contoso" },
    existing,
  );
  assert.equal(match, null, "different counterparties must never tie together");
}

// --- GUARDRAIL: an unknown sender (no counterparty) never merges on topic ---
{
  const existing = [northwind("Northwind Parkinson's Disease biomarker samples")];
  const match = resolveMatterMatch(
    { title: "Parkinson's disease biomarkers", text: "x", counterparty: "" },
    existing,
  );
  assert.equal(match, null, "topic similarity alone must never tie work together");
}

// --- Automated and human mail tie identically when it's the same work ---
{
  const existing = [northwind("Anti-TPO MC panel sourcing", ["TZC0100200"])];
  const match = resolveMatterMatch(
    {
      title: "INFORM: Event closed for participation",
      text: "Event TZC0100200_MC negative samples for Anti-TPO II FDA hold is closed",
      counterparty: "northwind",
    },
    existing,
  );
  assert.equal(
    match?.matterId,
    existing[0].matterId,
    "a robot notice about the same event belongs to that unit",
  );
}

// --- Naming: a raw notification subject is never a matter name ---
{
  // The model's own name wins when it's a real concern.
  assert.equal(
    matterNameFrom("Northwind anti-TPO pricing", "RE: something", "northwind", ""),
    "Northwind anti-TPO pricing",
  );
  // A transport-prefixed model name is rejected in favour of the code.
  assert.equal(
    matterNameFrom(
      "INFORM: New post in discussion: 000100-Jul2026",
      "INFORM: New post in discussion: 000100-Jul2026 by Elena Ruiz",
      "northwind",
      "discussion about RD001234 stability",
    ),
    "Northwind RD001234",
  );
  // No model name, no code: strip the noise and qualify with the counterparty.
  assert.equal(
    matterNameFrom(undefined, "RE: Strep A remnant samples", "fabrikam", ""),
    "Fabrikam — Strep A remnant samples",
  );
  // Never returns an empty name.
  assert.equal(matterNameFrom(undefined, "", "", ""), "Untitled matter");
}

console.log("v2-matter-key: OK");
