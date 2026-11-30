/**
 * The CRM registry's SHAPE and pure helpers — no storage, no fs, so the
 * client can format an amount without dragging Redis into the bundle.
 */

export type SalesforceStudy = {
  /** RCD_2818, RD007704, LMD_1234 — the code that appears in mail */
  code: string;
  name?: string;
  account?: string;
  status?: string;
  phase?: string;
};

export type SalesforceOpportunity = {
  /** RFQ or opportunity number as it appears in mail */
  code: string;
  name?: string;
  account?: string;
  stage?: string;
  /** Estimated value — what this thread is actually worth */
  amount?: number;
  closeDate?: string;
  owner?: string;
};

/** A site and its investigator — the people running awarded work */
export type SalesforceSite = {
  name: string;
  investigator?: string;
  city?: string;
  studyCode?: string;
  status?: string;
};

export type SalesforceRegistry = {
  studies: SalesforceStudy[];
  opportunities: SalesforceOpportunity[];
  sites?: SalesforceSite[];
  /** "api" when pulled live, "report" when pasted */
  source?: "api" | "report";
  /** Which discovered objects the live pull used */
  studyObject?: string;
  siteObject?: string;
  syncedAt?: string;
};

/**
 * Characters that can end a line or hide text once a field is placed in a
 * prompt: C0/C1 controls (CR, LF, VT, FF, NEL, NUL…), the Unicode line and
 * paragraph separators, zero-width and bidi format marks.
 */
const LINE_BREAKING =
  /[\p{Cc}\p{Zl}\p{Zp}\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/u;
const LINE_BREAKING_OR_SPACE =
  /[\s\p{Cc}\p{Zl}\p{Zp}\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]+/gu;

/** True when any string anywhere inside `value` carries a control/line-break character. */
export function hasControlChars(value: unknown): boolean {
  if (typeof value === "string") return LINE_BREAKING.test(value);
  if (Array.isArray(value)) return value.some(hasControlChars);
  if (value && typeof value === "object") {
    return Object.entries(value).some(
      ([k, v]) => LINE_BREAKING.test(k) || hasControlChars(v),
    );
  }
  return false;
}

/**
 * One line of plain text: every run of whitespace, control, or line-break
 * characters collapses to a single space. Non-strings become "".
 */
export function oneLine(value: unknown, max?: number): string {
  if (typeof value !== "string") return "";
  const flat = value.replace(LINE_BREAKING_OR_SPACE, " ").trim();
  return max != null ? Array.from(flat).slice(0, max).join("").trim() : flat;
}

function field(value: unknown, max: number): string | undefined {
  return oneLine(value, max) || undefined;
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (v): v is Record<string, unknown> => Boolean(v) && typeof v === "object",
      )
    : [];
}

/**
 * Coerce anything claiming to be a registry into the registry shape, with
 * every text field reduced to one bounded line. Every write goes through
 * this, whether it came from the API, a pasted report, or posted JSON.
 */
export function sanitizeRegistry(input: unknown): SalesforceRegistry {
  const reg = (input && typeof input === "object" ? input : {}) as Record<
    string,
    unknown
  >;
  const studies: SalesforceStudy[] = list(reg.studies)
    .map((s) => ({
      code: oneLine(s.code, 60),
      name: field(s.name, 90),
      account: field(s.account, 60),
      status: field(s.status, 40),
      phase: field(s.phase, 30),
    }))
    .filter((s) => s.code);
  const opportunities: SalesforceOpportunity[] = list(reg.opportunities)
    .map((o) => ({
      code: oneLine(o.code, 60),
      name: field(o.name, 90),
      account: field(o.account, 60),
      stage: field(o.stage, 40),
      amount:
        typeof o.amount === "number" && Number.isFinite(o.amount)
          ? o.amount
          : undefined,
      closeDate: field(o.closeDate, 30),
      owner: field(o.owner, 60),
    }))
    .filter((o) => o.code);
  const sites: SalesforceSite[] = list(reg.sites)
    .map((s) => ({
      name: oneLine(s.name, 80),
      investigator: field(s.investigator, 60),
      city: field(s.city, 40),
      studyCode: field(s.studyCode, 40),
      status: field(s.status, 40),
    }))
    .filter((s) => s.name);
  return {
    studies,
    opportunities,
    sites,
    ...(reg.source === "api" || reg.source === "report"
      ? { source: reg.source }
      : {}),
    ...(field(reg.studyObject, 80) ? { studyObject: field(reg.studyObject, 80) } : {}),
    ...(field(reg.siteObject, 80) ? { siteObject: field(reg.siteObject, 80) } : {}),
    ...(field(reg.syncedAt, 40) ? { syncedAt: field(reg.syncedAt, 40) } : {}),
  };
}

/** $88,180 → "$88k"; small values keep their precision */
export function formatAmount(amount: number): string {
  if (amount >= 1_000_000)
    return `$${(amount / 1_000_000).toFixed(amount >= 10_000_000 ? 0 : 1)}M`;
  if (amount >= 1_000) return `$${Math.round(amount / 1_000)}k`;
  return `$${Math.round(amount)}`;
}

/** Normalize a code for matching: RCD-2818, rcd_2818, RCD 2818 → RCD2818 */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Codes as they appear in real mail: study numbers, RD numbers, RFQs.
 * Deterministic — resolved before any model sees the email.
 */
export const CODE_PATTERN =
  /\b(RCD[_\s-]?\d{3,5}|LMD[_\s-]?\d{3,5}|RD\s?\d{6,7}|TGRP\d{1,3}|RFQ[\s#-]?\d{4,6}|P\d{9})\b/gi;

export type CodeLabel = { code: string; label: string };

/** Build a lookup from the registry: normalized code → display label. */
export function codeLabels(reg: SalesforceRegistry): Map<string, string> {
  const map = new Map<string, string>();
  for (const s of reg.studies) {
    const k = normalizeCode(s.code);
    if (!k) continue;
    const bits = [s.code.toUpperCase()];
    if (s.name) bits.push(s.name);
    else if (s.account) bits.push(s.account);
    map.set(k, bits.join(" — "));
  }
  for (const o of reg.opportunities) {
    const k = normalizeCode(o.code);
    if (!k || map.has(k)) continue;
    const bits = [o.code.toUpperCase()];
    if (o.name) bits.push(o.name);
    else if (o.account) bits.push(o.account);
    if (o.amount) bits.push(formatAmount(o.amount));
    map.set(k, bits.join(" — "));
  }
  return map;
}

/** normalized code → opportunity, for attaching value to a matter */
export function opportunityIndex(
  reg: SalesforceRegistry,
): Map<string, SalesforceOpportunity> {
  const map = new Map<string, SalesforceOpportunity>();
  for (const o of reg.opportunities) {
    const k = normalizeCode(o.code);
    if (k) map.set(k, o);
  }
  return map;
}

/**
 * Parse a pasted Salesforce report (CSV or TSV). Column names are
 * matched loosely so any of the standard report layouts works.
 */
export function parseSalesforceReport(text: string): SalesforceRegistry {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { studies: [], opportunities: [], sites: [] };
  const delim = lines[0].includes("\t") ? "\t" : ",";
  const split = (line: string) =>
    delim === "\t"
      ? line.split("\t")
      : (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) ?? []).map((c) =>
          c.replace(/,$/, "").replace(/^"|"$/g, "").replace(/""/g, '"').trim(),
        );
  const header = split(lines[0]).map((h) => h.toLowerCase());
  const find = (...names: string[]) =>
    header.findIndex((h) => names.some((n) => h.includes(n)));

  const iCode = find("study code", "study number", "study", "code", "number");
  const iName = find("name", "subject", "title");
  const iAccount = find("account", "client", "sponsor");
  const iStage = find("stage", "status");

  const studies: SalesforceStudy[] = [];
  const opportunities: SalesforceOpportunity[] = [];
  for (const line of lines.slice(1)) {
    const cells = split(line);
    const rawCode = (iCode >= 0 ? cells[iCode] : "") || "";
    const codeMatch = rawCode.match(CODE_PATTERN)?.[0] ?? rawCode;
    const code = oneLine(codeMatch, 60);
    if (!code) continue;
    const rec = {
      code,
      name: iName >= 0 ? field(cells[iName], 80) : undefined,
      account: iAccount >= 0 ? field(cells[iAccount], 60) : undefined,
      status: iStage >= 0 ? field(cells[iStage], 40) : undefined,
    };
    if (/^rfq/i.test(code)) {
      opportunities.push({ ...rec, stage: rec.status });
    } else {
      studies.push(rec);
    }
  }
  return { studies, opportunities, sites: [] };
}
