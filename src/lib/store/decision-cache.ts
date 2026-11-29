import type { Confidence, TriageAction } from "@/lib/inbox/classify";
import {
  accountKey,
  kvDelete,
  kvGet,
  kvGetMany,
  kvSet,
} from "@/lib/store/kv";

/**
 * Persistent per-message triage decisions so repeat inbox loads
 * never re-pay Gemini for mail it already classified.
 *
 * Model and rule grades share one document per mailbox. User corrections
 * live under one key per message instead: the document is replaced
 * wholesale on every save, so a grading pass that read it before a
 * correction landed would otherwise erase that correction when it writes.
 * A live correction always wins over whatever the document holds.
 */

export type CachedDecision = {
  action: TriageAction;
  confidence: Confidence;
  reason: string;
  instruction?: string;
  /** The implied action ("Fix the autopay payment" / "Be aware: …") */
  task?: string;
  /** Life bucket ("Old trip", "Groceries — delivered") */
  category?: string;
  /** 0 noise · 1 marginal · 2 relevant · 3 critical */
  importance?: number;
  /** The specific deed, or "none" */
  deed?: string;
  source: "gemini" | "rules" | "override" | "learned";
  ruleId: string;
  ts: number;
  v: number;
};

const TTL_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;

type CacheFile = Record<string, CachedDecision>;

function keyFor(accountEmail: string) {
  return `decisions:${accountKey(accountEmail)}`;
}

function overrideKey(accountEmail: string, id: string) {
  return `decision-override:${accountKey(accountEmail)}:${id}`;
}

/** When the account's decisions were last cleared; older corrections are void. */
function epochKey(accountEmail: string) {
  return `decision-epoch:${accountKey(accountEmail)}`;
}

async function readAll(accountEmail: string): Promise<CacheFile> {
  return (await kvGet<CacheFile>(keyFor(accountEmail))) ?? {};
}

function live(
  d: CachedDecision | undefined,
  promptVersion: number,
  now: number,
): d is CachedDecision {
  return Boolean(d) && d!.v === promptVersion && now - d!.ts <= TTL_MS;
}

/** The user's own corrections for these messages that are still in force. */
export async function loadOverrides(
  accountEmail: string,
  ids: string[],
  promptVersion: number,
): Promise<Map<string, CachedDecision>> {
  const out = new Map<string, CachedDecision>();
  if (ids.length === 0) return out;
  const epoch = epochKey(accountEmail);
  const keys = new Map(ids.map((id) => [overrideKey(accountEmail, id), id]));
  const found = await kvGetMany<CachedDecision | number>([...keys.keys(), epoch]);
  const clearedAt = Number(found.get(epoch) ?? 0);
  const now = Date.now();
  for (const [key, id] of keys) {
    const d = found.get(key) as CachedDecision | undefined;
    if (!live(d, promptVersion, now) || d.source !== "override") continue;
    if (d.ts <= clearedAt) continue;
    out.set(id, d);
  }
  return out;
}

export async function loadDecisions(
  accountEmail: string,
  ids: string[],
  promptVersion: number,
): Promise<Map<string, CachedDecision>> {
  const [all, overrides] = await Promise.all([
    readAll(accountEmail),
    loadOverrides(accountEmail, ids, promptVersion),
  ]);
  const now = Date.now();
  const out = new Map<string, CachedDecision>();
  for (const id of ids) {
    const override = overrides.get(id);
    if (override) {
      out.set(id, override);
      continue;
    }
    const hit = all[id];
    if (live(hit, promptVersion, now)) out.set(id, hit);
  }
  return out;
}

/** Store the user's correction of one message, touching no other entry. */
export async function saveOverride(
  accountEmail: string,
  id: string,
  decision: CachedDecision,
): Promise<void> {
  await kvSet(
    overrideKey(accountEmail, id),
    { ...decision, source: "override" },
    { ttlSeconds: Math.ceil(TTL_MS / 1000) },
  );
}

export async function saveDecisions(
  accountEmail: string,
  entries: Map<string, CachedDecision>,
): Promise<void> {
  if (entries.size === 0) return;
  const grades = new Map<string, CachedDecision>();
  const overrides: Promise<void>[] = [];
  for (const [id, d] of entries) {
    if (d.source === "override") overrides.push(saveOverride(accountEmail, id, d));
    else grades.set(id, d);
  }
  await Promise.all(overrides);
  if (grades.size === 0) return;

  const all = await readAll(accountEmail);
  for (const [id, d] of grades) all[id] = d;

  // Evict oldest when oversized
  const keys = Object.keys(all);
  if (keys.length > MAX_ENTRIES) {
    keys
      .sort((a, b) => (all[a].ts ?? 0) - (all[b].ts ?? 0))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete all[k]);
  }

  await kvSet(keyFor(accountEmail), all);
}

/**
 * Drop every cached decision for an account. Used when the user's
 * profile ("about me" memory) changes — new self-knowledge can change
 * what Gemini would decide, so everything gets a fresh look.
 */
export async function clearDecisions(accountEmail: string): Promise<void> {
  await kvSet(epochKey(accountEmail), Date.now());
  await kvDelete(keyFor(accountEmail));
}
