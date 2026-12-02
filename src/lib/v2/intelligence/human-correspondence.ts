import type { Conversation } from "../providers/types";
import { readableBody } from "./html-text";

/**
 * Human correspondence — the mail a person sat down and wrote to you.
 *
 * The worst thing this system can do is bin a letter from someone who knows
 * you. A referral from a family friend, opening "Hi Conall, this is Rachel's
 * Dad", reached "Safe to delete" because nothing in the existing safety layer
 * had an opinion about it: the sender was not yet a saved contact, so
 * `known_sender` did not fire; the note asked a favour rather than raising an
 * obligation, so `open_ask` and `pending_obligation` did not fire either. Every
 * veto was about the *state of the work*, and none about the *kind of mail*.
 *
 * So this is deliberately not a classifier. It answers one narrow question —
 * did a person greet you by name — and it answers it in code, because a model
 * that is already wrong about the mail cannot be trusted to grade itself.
 *
 * It errs toward "human" on purpose. A false positive leaves mail sitting in
 * the inbox, which costs a moment; a false negative deletes a letter from a
 * friend, which costs the user's trust in everything else here.
 */

/**
 * Addresses a person does not write from. Two kinds: machines that never take a
 * reply (no-reply, mailer-daemon), and broadcast identities a company sends its
 * mail-merges under (updates@, newsletter@). The second kind is the one that
 * matters here — a marketing blast that opens "Hi Conall" is not a letter, and
 * without this it would be held back beside a real one and cheapen the pile
 * that is meant to hold only real ones.
 *
 * Still deliberately narrow: "hello@", "team@" and "info@" are left off, because
 * a small company's real person answers those.
 */
const MACHINE_LOCAL_PART =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|mailer[-_.]?daemon|postmaster|bounce[sd]?|notifications?|auto[-_.]?(reply|confirm|responder)|updates?|newsletters?|news|marketing|mailing|digest|campaigns?|noreply)\b/i;

export function isMachineAddress(email: string | null | undefined): boolean {
  const local = (email ?? "").split("@")[0] ?? "";
  return MACHINE_LOCAL_PART.test(local.trim());
}

/**
 * Boilerplate a client wraps around the real body. The one that matters is the
 * Microsoft external-sender banner, which lands in front of the greeting on the
 * same line — "You don't often get email from x. Learn why this is important
 * Hi Conall" — and hides the salutation from a rule that reads the opening.
 */
const BANNERS: RegExp[] = [
  /You don'?t often get email from[\s\S]*?Learn why this is important\s*/i,
  /This (message|email) (was sent from|originated) (outside|from outside)[^\n]*/i,
  /\[?\s*EXTERNAL(?:\s+EMAIL)?\s*\]?[:\-]?\s*/i,
  /CAUTION:[^\n]*external[^\n]*/i,
];

function stripBoilerplate(text: string): string {
  let cleaned = text.replace(/\r\n?/g, "\n").replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "");
  for (const banner of BANNERS) cleaned = cleaned.replace(banner, " ");
  return cleaned.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ");
}

/**
 * Where quoted history begins: a reply attribution ("On Fri, Pat wrote:"), an
 * Outlook original-message or forward separator, or an Outlook header block.
 * Everything from the first of these down is someone else's earlier mail.
 */
const QUOTE_START: RegExp[] = [
  /^[ \t]*On\b[^\n]{0,300}?\bwrote:[ \t]*$/im,
  /^[ \t]*-{2,}[ \t]*(Original Message|Forwarded message)[ \t]*-{2,}/im,
  /^[ \t]*Begin forwarded message:/im,
  /^[ \t]*_{8,}[ \t]*\n[ \t]*From:/im,
  /^[ \t]*From:[^\n]*\n[ \t]*(Sent|Date):/im,
];

/**
 * The part of a body the sender wrote themselves: quoted history and
 * ">"-prefixed lines removed. When nothing of the sender's own remains, the
 * whole body is kept, so a reply cannot hide its own greeting by opening with
 * an attribution line.
 */
function ownText(text: string): string {
  let end = text.length;
  for (const marker of QUOTE_START) {
    const found = marker.exec(text);
    if (found && found.index < end) end = found.index;
  }
  const own = text
    .slice(0, end)
    .split("\n")
    .filter((line) => !/^\s*>/.test(line))
    .join("\n");
  return own.trim() ? own : text;
}

/**
 * Openings a person uses. "Dear" and "Hi" carry the same weight here — the
 * signal is the greeting plus the name, not the register. A greeting counts
 * wherever it sits in the sender's own text: after a preamble, after blank
 * lines, or mid-line. The addressee is read by lookahead so one greeting's
 * window never swallows the next greeting.
 */
const SALUTATION =
  /(?<![a-z])(hi|hey|hello|dear|good\s+(?:morning|afternoon|evening)|greetings)(?![a-z])(?=(\s*[^\n]{0,60}))/gi;

/** Strip punctuation and case so "Conall," and "conall" compare equal. */
function normalise(value: string): string {
  return value.toLowerCase().replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * The names the user answers to: the display name mail is addressed to, and the
 * local part of their own address. "conall@rditrials.com" yields "conall";
 * "Conall Arora" yields "conall" and "arora".
 */
export function ownNames(
  conversation: Conversation,
  ownEmail: string | null | undefined,
): string[] {
  const names = new Set<string>();
  const add = (value: string | null | undefined) => {
    for (const part of normalise(value ?? "").split(" ")) {
      // Two letters is the shortest real name; one would match any initial.
      if (part.length >= 2) names.add(part);
    }
  };

  const own = (ownEmail ?? "").toLowerCase().trim();
  add(own.split("@")[0]?.replace(/[._-]+/g, " "));
  for (const message of conversation.messages) {
    for (const address of message.to) {
      if (own && address.email?.toLowerCase().trim() === own) add(address.name);
    }
  }
  return [...names];
}

/**
 * The greeting, if the sender's own text greets one of `names`. Quoted history
 * is not read: a "Dear Conall" in an earlier message someone quoted is not this
 * sender greeting you.
 */
export function personalGreeting(text: string, names: string[]): string | null {
  if (names.length === 0) return null;
  const own = ownText(stripBoilerplate(text));
  SALUTATION.lastIndex = 0;
  for (const match of own.matchAll(SALUTATION)) {
    const addressed = normalise(match[2] ?? "");
    if (!addressed) continue;
    const words = addressed.split(" ");
    if (words.some((word) => names.includes(word))) {
      return `${match[1]}${match[2]}`.trim();
    }
  }
  return null;
}

/**
 * True when a person wrote to this user by name. Inbound mail only — a greeting
 * in something the user sent is their own handwriting, not correspondence owed
 * to them.
 */
export function isHumanCorrespondence(
  conversation: Conversation,
  ownEmail: string | null | undefined,
): boolean {
  const names = ownNames(conversation, ownEmail);
  if (names.length === 0) return false;
  return conversation.messages.some((message) => {
    if (message.isOutgoing) return false;
    if (isMachineAddress(message.from.email)) return false;
    return personalGreeting(readableBody(message), names) !== null;
  });
}
