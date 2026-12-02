/**
 * The sign-in allowlist must not publish a personal mailbox in the repository.
 *
 * Anyone who can read the source can read a string literal in this module.
 * `allowedEmails` feeds `isAllowedOrgEmail`, and that is the only accept/reject
 * decision in the Auth.js sign-in callback (`src/auth.ts`), the account-link
 * check in the jwt callback, `requireMailSession` (`src/lib/mail/session.ts`),
 * and `isV2Enabled` (`src/lib/v2/session.ts`). A mailbox that is admitted while
 * `SEER_ALLOWED_EMAILS` and `ALLOWED_EMAIL` are unset was compiled into the
 * product.
 *
 * These assertions fail while that mailbox is still in the source. They pass
 * once non-organization addresses are supplied only through those environment
 * variables. The HTTP Auth.js route, the database session loaders, and the
 * v2 account resolver are not started here: each of them calls
 * `isAllowedOrgEmail` and does not keep a second list.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  allowedEmails,
  DOMAINS_ENV,
  EMAILS_ENV,
  isAllowedOrgEmail,
  LEGACY_EMAIL_ENV,
  ORG_DOMAIN,
} from "../src/lib/auth/org.ts";

const ALLOWLIST_SOURCES = [
  "../src/lib/auth/org.ts",
  "../src/auth.ts",
  "../src/lib/mail/session.ts",
  "../src/lib/v2/session.ts",
] as const;

const saved = {
  emails: process.env[EMAILS_ENV],
  legacy: process.env[LEGACY_EMAIL_ENV],
  domains: process.env[DOMAINS_ENV],
};

function restoreEnv(): void {
  for (const [key, value] of [
    [EMAILS_ENV, saved.emails],
    [LEGACY_EMAIL_ENV, saved.legacy],
    [DOMAINS_ENV, saved.domains],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function clearAllowlistEnv(): void {
  delete process.env[EMAILS_ENV];
  delete process.env[LEGACY_EMAIL_ENV];
  delete process.env[DOMAINS_ENV];
}

/** String literals only. Comments and example text are not addresses the program loads. */
function stringLiterals(source: string): string[] {
  const literals: string[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") {
      const next = source.indexOf("\n", i + 2);
      i = next < 0 ? source.length : next + 1;
      continue;
    }
    if (c === "/" && source[i + 1] === "*") {
      const next = source.indexOf("*/", i + 2);
      i = next < 0 ? source.length : next + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      i += 1;
      let value = "";
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\") {
          value += source[i + 1] ?? "";
          i += 2;
          continue;
        }
        if (quote === "`" && source[i] === "$" && source[i + 1] === "{") {
          i += 2;
          let depth = 1;
          while (i < source.length && depth > 0) {
            if (source[i] === "{") depth += 1;
            else if (source[i] === "}") depth -= 1;
            i += 1;
          }
          value += " ";
          continue;
        }
        value += source[i];
        i += 1;
      }
      literals.push(value);
      i += 1;
      continue;
    }
    i += 1;
  }
  return literals;
}

function isMailbox(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function outsideOrganization(address: string): boolean {
  const at = address.lastIndexOf("@");
  return address.slice(at + 1).toLowerCase() !== ORG_DOMAIN.toLowerCase();
}

function publishedMailboxes(relativePath: string): string[] {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  return stringLiterals(source).filter(isMailbox);
}

try {
  clearAllowlistEnv();

  const published = ALLOWLIST_SOURCES.flatMap(publishedMailboxes);
  const personal = published.filter(outsideOrganization);

  // Same predicate as the Auth.js signIn callback: a true result admits the
  // account. Mixed case is what a provider profile can send; parse() folds it.
  const admitted = personal.filter(
    (address) =>
      isAllowedOrgEmail(address) || isAllowedOrgEmail(address.toUpperCase()),
  );
  assert.equal(
    admitted.length,
    0,
    "sign-in accepts a personal mailbox that is published in the allowlist source while the environment allowlist is unset",
  );
  assert.equal(
    personal.length,
    0,
    "the allowlist source publishes a mailbox outside the organization domain",
  );

  const compiledIn = allowedEmails().filter(outsideOrganization);
  assert.equal(
    compiledIn.length,
    0,
    `${EMAILS_ENV} and ${LEGACY_EMAIL_ENV} are unset, but the sign-in allowlist still names a mailbox outside @${ORG_DOMAIN}`,
  );

  // The operator path stays the way in. A placeholder stands in for a real
  // mailbox so this file never contains one.
  process.env[EMAILS_ENV] = " Desk.Owner@example.com ";
  assert.equal(isAllowedOrgEmail("desk.owner@example.com"), true);
  assert.equal(isAllowedOrgEmail("stranger@example.com"), false);
  assert.equal(
    allowedEmails().filter(outsideOrganization).length,
    1,
    "an environment allowlist of one placeholder should be the only non-organization mailbox",
  );
} finally {
  restoreEnv();
}

console.log("owner-mailbox-exposure: OK");
