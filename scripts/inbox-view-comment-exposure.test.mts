/**
 * The inbox projection must not publish a real mailbox.
 *
 * buildInboxView is the only place a conversation becomes a row. Its query
 * explains, in a SQL comment, why a raw address is a poor label. That comment
 * is part of the statement the product sends, and this repository is public,
 * so the comment is readable with no account and no running deployment.
 *
 * A comment may illustrate the point with a reserved documentation address
 * (billing@example.com). Any other mailbox in that query, or in the gate that
 * repeats the same example, is the exposure.
 *
 * This test fails while that mailbox is still in the query. It passes once
 * the example is synthetic or gone.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setPoolForTesting } from "../src/lib/v2/db/pool.ts";
import { asAccountId } from "../src/lib/v2/db/types.ts";
import { buildInboxView } from "../src/lib/v2/view/build.ts";

/** RFC 2606 / RFC 6761 names that are not a real organization. */
const SYNTHETIC_DOMAIN =
  /^(?:[a-z0-9-]+\.)*(?:example\.com|example\.org|example\.net|example|invalid|test|localhost)$/i;

function mailboxes(text: string): string[] {
  return text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];
}

function realMailboxes(text: string): string[] {
  return mailboxes(text).filter((address) => {
    const domain = address.slice(address.lastIndexOf("@") + 1);
    return !SYNTHETIC_DOMAIN.test(domain);
  });
}

const queries: string[] = [];
setPoolForTesting({
  query: async (sql: string) => {
    queries.push(sql);
    if (sql.includes("from seer.mail_accounts")) {
      return { rows: [{ email: "viewer@example.com" }] };
    }
    if (sql.includes("provider_total")) {
      return { rows: [{ provider_total: 0 }] };
    }
    if (sql.includes("count(*)")) {
      return { rows: [{ n: 0 }] };
    }
    return { rows: [] };
  },
} as never);

let inboxQuery: string | undefined;
let viewJson = "";
try {
  const view = await buildInboxView(
    asAccountId("11111111-1111-4111-8111-111111111111"),
    "google",
  );
  viewJson = JSON.stringify(view);
  inboxQuery = queries.find(
    (sql) =>
      sql.includes("from seer.conversations") && sql.includes("as from_display"),
  );
} finally {
  setPoolForTesting(null);
}

assert.ok(inboxQuery, "buildInboxView must issue the inbox projection query");
// The comment is not a selected column. An empty mailbox must not invent one.
assert.equal(viewJson.includes("@"), false);

const personNameGate = readFileSync(
  new URL("./v2-person-name.test.mts", import.meta.url),
  "utf8",
);

const exposures = [
  ["inbox projection query", realMailboxes(inboxQuery).length],
  ["person-name gate", realMailboxes(personNameGate).length],
] as const;
const leaked = exposures.filter(([, count]) => count !== 0);
assert.equal(
  leaked.map(([where, count]) => `${where}: ${count}`).join("; "),
  "",
  "a real mailbox is still published; use a synthetic address such as billing@example.com",
);

console.log("inbox-view-comment-exposure: OK");
