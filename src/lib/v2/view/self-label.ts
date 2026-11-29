/**
 * "You" is how the signed-in mailbox is named on screen. It is earned by an
 * address match and nothing else: a display name is whatever the sender typed,
 * and anyone can send mail as `You <someone@else>` or `"Ada, You"`.
 */
export const SELF_LABEL = "You";

/** Letters from other scripts that render as Y, o or u in common UI fonts. */
const LOOKALIKE: Record<string, string> = {
  "\u03a5": "y", // Greek capital upsilon
  "\u03d2": "y", // Greek upsilon with hook
  "\u0423": "y", // Cyrillic capital u
  "\u0443": "y", // Cyrillic small u
  "\u04ae": "y", // Cyrillic straight u
  "\u04af": "y", // Cyrillic small straight u
  "\u039f": "o", // Greek capital omicron
  "\u03bf": "o", // Greek small omicron
  "\u041e": "o", // Cyrillic capital o
  "\u043e": "o", // Cyrillic small o
  "\u0555": "o", // Armenian capital oh
  "\u0585": "o", // Armenian small oh
  "\u03c5": "u", // Greek small upsilon
  "\u057d": "u", // Armenian small seh
  "\u1d1c": "u", // Latin letter small capital u
};

function fold(text: string): string {
  return [...text.normalize("NFKD").replace(/\p{M}+/gu, "")]
    .map((ch) => LOOKALIKE[ch] ?? ch)
    .join("")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

function isSelfWord(text: string): boolean {
  return fold(text) === "you";
}

/**
 * Whether a display name would show up as the self label anywhere it is
 * rendered: as written, flipped from "Last, First", or cut to a first name
 * for a thread summary.
 */
export function readsAsSelfLabel(name: string | null | undefined): boolean {
  const text = (name ?? "").trim();
  if (!text) return false;
  if (isSelfWord(text)) return true;
  for (const segment of text.split(",")) {
    if (isSelfWord(segment)) return true;
    const firstWord = segment.trim().split(/[\s@]+/)[0] ?? "";
    if (isSelfWord(firstWord)) return true;
  }
  return false;
}

/**
 * The display name to show for an address that is not the signed-in mailbox.
 * Empty when the name would read as the self label, so callers fall back to
 * the address.
 */
export function outsideDisplayName(name: string | null | undefined): string {
  const text = (name ?? "").trim();
  return readsAsSelfLabel(text) ? "" : text;
}

/** A name made from an address's local part, unless it reads as the self label. */
export function outsideLocalPart(email: string | null | undefined): string {
  const local = (email ?? "").split("@")[0]?.trim() ?? "";
  return isSelfWord(local) ? "" : local;
}

export function isOwnAddress(
  email: string | null | undefined,
  ownEmail: string | null | undefined,
): boolean {
  const own = (ownEmail ?? "").trim().toLowerCase();
  return own.length > 0 && (email ?? "").trim().toLowerCase() === own;
}

/**
 * The sender name for a list row: the self label only when the address is the
 * signed-in mailbox, otherwise the sender's own name, or their address when
 * the name would read as the self label. `isYou` travels with the row so later
 * steps never re-derive it from the name.
 */
export function senderLabel(
  message: { fromName: string; fromEmail: string },
  ownEmail: string | null | undefined,
): { fromName: string; isYou: boolean } {
  if (isOwnAddress(message.fromEmail, ownEmail)) {
    return { fromName: SELF_LABEL, isYou: true };
  }
  return {
    fromName: outsideDisplayName(message.fromName) || message.fromEmail,
    isYou: false,
  };
}
