/**
 * Threads, not messages — the same conversation shows as ONE row, the
 * way Gmail renders it: strictly one row per thread id, labeled with a
 * Gmail-style participant summary ("Rebecca, You · 3"). An earlier
 * version forked rows when the recipient group changed mid-thread —
 * real threads vary their cc lists constantly, so that fragmented one
 * conversation into several confusing rows.
 */

import {
  SELF_LABEL,
  outsideDisplayName,
  outsideLocalPart,
  readsAsSelfLabel,
} from "@/lib/v2/view/self-label";

type ThreadItem = {
  id: string;
  threadId: string;
  receivedAt: string;
  fromEmail: string;
  fromName: string;
  /** Set by the routes from an address match with the signed-in mailbox. */
  isYou?: boolean;
};

/** A sender's first name for the summary, never the self label. */
function summaryName(fromName: string, fromEmail: string): string {
  const name = outsideDisplayName(fromName);
  // "Bates, Rebecca J" is Last-comma-First — the display name is
  // the token AFTER the comma ("Rebecca"), like Gmail shows it.
  const source = name.includes(",") ? (name.split(",")[1]?.trim() ?? name) : name;
  const first = source.split(/[\s@]+/)[0] ?? "";
  if (first && !readsAsSelfLabel(first)) return first;
  return outsideLocalPart(fromEmail) || fromEmail;
}

/**
 * One row per thread, represented by its NEWEST message (whose
 * classification the thread-turn logic already made authoritative).
 * `threadSenders` lists distinct senders chronologically (Gmail's
 * "fs2117, me, Faisal"); `threadCount` is how many inbox messages
 * collapsed underneath.
 */
export function collapseThreads<T extends ThreadItem>(
  items: T[],
): (T & { threadCount: number; threadSenders?: string[] })[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const list = groups.get(item.threadId) ?? [];
    list.push(item);
    groups.set(item.threadId, list);
  }

  const out: (T & { threadCount: number; threadSenders?: string[] })[] = [];
  const emitted = new Set<string>();
  for (const item of items) {
    if (emitted.has(item.threadId)) continue;
    emitted.add(item.threadId);
    const list = [...(groups.get(item.threadId) ?? [item])].sort(
      (a, b) =>
        new Date(a.receivedAt).getTime() - new Date(b.receivedAt).getTime(),
    );
    const newest = list[list.length - 1];

    // Distinct senders in speaking order, first names only — like
    // Gmail's thread row.
    const senders: string[] = [];
    const seen = new Set<string>();
    for (const m of list) {
      const k = m.fromEmail.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      senders.push(m.isYou ? SELF_LABEL : summaryName(m.fromName, m.fromEmail));
    }

    out.push({
      ...newest,
      fromName: newest.isYou
        ? newest.fromName
        : outsideDisplayName(newest.fromName) || newest.fromEmail,
      threadCount: list.length,
      threadSenders: senders.length > 1 ? senders.slice(0, 4) : undefined,
    });
  }
  return out;
}
