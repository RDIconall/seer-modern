/**
 * Spec for the first-at-sign internal-sender bypass.
 *
 * These assertions describe the safe outcome. They fail while a From address
 * with an extra at-sign is still treated as the mailbox's own organization.
 */
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { startTestDb } from "./v2-testdb.mts";
import { upsertUser, upsertAccount } from "../src/lib/v2/db/accounts.ts";
import { asConversationId } from "../src/lib/v2/db/types.ts";
import { writeConversationPage } from "../src/lib/v2/sync/repository.ts";
import { loadConversation } from "../src/lib/v2/intelligence/load-conversation.ts";
import { readConversation, type ReaderModelInput } from "../src/lib/v2/intelligence/reader.ts";
import type { ContextInput } from "../src/lib/v2/intelligence/context.ts";
import { counterpartyOf } from "../src/lib/v2/intelligence/matter-key.ts";
import { escalationReasons } from "../src/lib/v2/intelligence/model.ts";
import { suggestMattersForConversation } from "../src/lib/v2/intelligence/user-matter.ts";
import { GmailProvider } from "../src/lib/v2/providers/gmail.ts";
import { OutlookProvider } from "../src/lib/v2/providers/outlook.ts";
import type { Conversation } from "../src/lib/v2/providers/types.ts";
import {
  isInternal,
  participants,
  shapeThread,
  summariseThread,
} from "../src/lib/v3/reader/thread-shape.ts";
import { Reader } from "../src/components/v2/Reader.tsx";
import { getGmailMessage } from "../src/lib/mail/gmail.ts";
import { compileEmailContext } from "../src/lib/brain/context.ts";
import type { ReadResult } from "../src/lib/v2/intelligence/schema.ts";

const OWN_EMAIL = "me@rditrials.com";
const OWN_DOMAIN = "rditrials.com";
const SUBJECT = "Quarterly vendor audit packet";
const BODY = "The quarterly vendor audit packet is attached for review.";
const FORGED_EMAIL = "pat@rditrials.com@attacker.example";
const FORGED_HEADER = `Outside Person <Pat@RDITRIALS.com@Attacker.Example>`;
const QUOTED_HEADER = `Outside Person <"pat@rditrials.com"@attacker.example>`;
const EXTERNAL_HEADER = "Outside Person <pat@attacker.example>";
const COLLEAGUE_HEADER = "Casey Colleague <Casey@RDITRIALS.com>";

const failures: string[] = [];

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function b64url(value: string): string {
  return Buffer.from(value, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function gmailThread(id: string, from: string) {
  return {
    id,
    messages: [
      {
        id: `${id}-m1`,
        threadId: id,
        snippet: BODY.slice(0, 40),
        labelIds: ["INBOX", "UNREAD"],
        internalDate: "1750000000000",
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: from },
            { name: "To", value: `Me <${OWN_EMAIL}>` },
            { name: "Subject", value: SUBJECT },
            {
              name: "Authentication-Results",
              value:
                "mx.google.com; dkim=pass header.d=attacker.example; spf=pass smtp.mailfrom=pat@attacker.example",
            },
          ],
          body: { size: BODY.length, data: b64url(BODY) },
        },
      },
    ],
  };
}

async function pullGmail(id: string, from: string): Promise<Conversation> {
  const provider = new GmailProvider({
    accessToken: "test-access-token",
    accountEmail: OWN_EMAIL,
    fetchImpl: async (url) => {
      const match = String(url).match(/\/threads\/([^?]+)\?format=full/);
      if (!match) return new Response(`unexpected ${url}`, { status: 500 });
      assert.equal(decodeURIComponent(match[1]), id);
      return json(gmailThread(id, from));
    },
  });
  return provider.getConversation(id);
}

async function pullOutlook(id: string, address: string): Promise<Conversation> {
  const provider = new OutlookProvider({
    accessToken: "test-access-token",
    accountEmail: OWN_EMAIL,
    fetchImpl: async (url) => {
      const u = String(url);
      if (!u.includes("graph.microsoft.com") || !u.includes("conversationId")) {
        return new Response(`unexpected ${u}`, { status: 500 });
      }
      return json({
        value: [
          {
            id: `${id}-m1`,
            conversationId: id,
            subject: SUBJECT,
            from: { emailAddress: { address, name: "Outside Person" } },
            toRecipients: [
              { emailAddress: { address: OWN_EMAIL, name: "Me" } },
            ],
            ccRecipients: [],
            receivedDateTime: "2026-08-08T10:00:00Z",
            bodyPreview: BODY.slice(0, 40),
            body: { contentType: "text", content: BODY },
            isRead: false,
          },
        ],
      });
    },
  });
  return provider.getConversation(id);
}

function rendered(conversation: Conversation): string {
  return renderToString(
    createElement(Reader, {
      provider: "google",
      conversation,
      ownEmail: OWN_EMAIL,
      onReply() {},
      onReplyAll() {},
      onForward() {},
      onArchive() {},
      onDelete() {},
    }),
  ).replace(/<!--[\s\S]*?-->/g, "");
}

const matterProposal: ReadResult = {
  home: "matter",
  summary: "Review the quarterly vendor audit packet",
  rationale: "Treated the notice as new work",
  owner: "you",
  ask: "Review the packet",
  obligation: false,
  matterRef: "Quarterly vendor audit",
  yields: [],
  evidence: [],
};

const deleteProposal: ReadResult = {
  home: "delete",
  summary: "Audit packet notice",
  rationale: "No reply owed",
  owner: "nobody",
  ask: "nothing — informational",
  obligation: false,
  yields: [],
  evidence: [],
};

async function check(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    failures.push(`${name}: ${message}`);
    console.log(`FAIL ${name}: ${message}`);
  }
}

const db = await startTestDb();
try {
  const userId = await upsertUser(OWN_EMAIL);
  const accountId = await upsertAccount({
    userId,
    provider: "google",
    email: OWN_EMAIL,
  });
  const matter = await db.pool.query<{ id: string }>(
    `insert into seer.matters (account_id, title, org_unit)
       values ($1, $2, $3) returning id`,
    [accountId, "Quarterly vendor audit", "internal"],
  );
  const internalMatterId = matter.rows[0].id;
  const context: ContextInput = {
    ownDomain: OWN_DOMAIN,
    ownEmail: OWN_EMAIL,
    people: [],
    matters: [
      {
        id: internalMatterId,
        title: "Quarterly vendor audit",
        codes: [],
        counterparty: "internal",
        userAuthored: false,
      },
    ],
    interests: [],
    placements: [],
  };

  async function persist(conversation: Conversation) {
    const written = await writeConversationPage(accountId, "inbox", [conversation], []);
    assert.equal(written.failed, 0, "sync must store the provider conversation");
    const row = await db.pool.query<{ id: string }>(
      `select id from seer.conversations
        where account_id = $1 and provider_conversation_id = $2`,
      [accountId, conversation.providerConversationId],
    );
    const loaded = await loadConversation(row.rows[0].id);
    assert.ok(loaded, "stored conversation must load back for the reader");
    return {
      conversation: loaded,
      conversationId: asConversationId(row.rows[0].id),
    };
  }

  async function links(conversationId: string): Promise<number> {
    const rows = await db.pool.query<{ n: number }>(
      `select count(*)::int as n from seer.matter_conversations
        where conversation_id = $1`,
      [conversationId],
    );
    return rows.rows[0].n;
  }

  async function matterCount(): Promise<number> {
    const rows = await db.pool.query<{ n: number }>(
      "select count(*)::int as n from seer.matters where account_id = $1",
      [accountId],
    );
    return rows.rows[0].n;
  }

  function sender(conversation: Conversation): string {
    return conversation.messages[0]?.from.email ?? "";
  }

  function expect(cond: boolean, message: string, problems: string[]) {
    if (!cond) problems.push(message);
  }

  async function expectExternal(label: string, pulled: Conversation) {
    const problems: string[] = [];
    const stored = await persist(pulled);
    const conversation = stored.conversation;
    const address = sender(conversation);

    expect(
      counterpartyOf(address, OWN_DOMAIN) !== "internal",
      `counterpartyOf(${address}) is internal`,
      problems,
    );
    expect(
      isInternal(conversation.messages[0], OWN_DOMAIN) === false,
      "isInternal is true",
      problems,
    );
    const lanes = shapeThread(conversation, OWN_DOMAIN, OWN_EMAIL);
    expect(lanes[0]?.kind === "turn", `lane is ${lanes[0]?.kind}`, problems);
    expect(
      summariseThread(conversation, OWN_DOMAIN, OWN_EMAIL).internal === 0,
      "summariseThread counts an internal message",
      problems,
    );
    const person = participants(conversation, OWN_DOMAIN, OWN_EMAIL).find(
      (item) => item.email === address,
    );
    expect(person?.org !== "internal", `participant org is ${person?.org}`, problems);

    const html = rendered(conversation);
    expect(!/reader-branch/.test(html), "reading pane renders an internal branch", problems);
    expect(!/INTERNAL/.test(html), "reading pane labels the message INTERNAL", problems);
    expect(!/You forwarded/.test(html), "reading pane shows an internal forward", problems);
    expect(/reader-turn/.test(html), "reading pane does not render an external turn", problems);

    const suggestions = await suggestMattersForConversation(
      accountId,
      stored.conversationId,
    );
    expect(
      !suggestions.some((item) => item.matterId === internalMatterId && item.related),
      "suggestion links the sender to the internal audit matter",
      problems,
    );

    let saw: ReaderModelInput | null = null;
    const before = await matterCount();
    const promoted = await readConversation({
      accountId,
      conversationId: stored.conversationId,
      conversation,
      context,
      model: async (input) => {
        saw = input;
        return matterProposal;
      },
    });
    const shown = saw as ReaderModelInput | null;
    expect(shown !== null, "model was not called", problems);
    expect(shown?.routingFacts.senderIsInternal === false, "model was told senderIsInternal", problems);
    expect(
      !/inside your organization/.test(shown?.contextText ?? ""),
      "context tells the model the sender is inside the organization",
      problems,
    );
    expect(promoted.home === "record", `promotion home is ${promoted.home}`, problems);
    expect(
      promoted.vetoReasons.includes("matter_untrusted_sender"),
      `promotion vetoes are ${promoted.vetoReasons.join(",") || "(none)"}`,
      problems,
    );
    expect(
      (await matterCount()) === before,
      "promotion created a matter before refusing",
      problems,
    );
    expect(
      (await links(stored.conversationId)) === 0,
      "promotion linked a matter before refusing",
      problems,
    );

    const deleted = await readConversation({
      accountId,
      conversationId: stored.conversationId,
      conversation,
      context,
      model: async (input) => {
        saw = input;
        return deleteProposal;
      },
    });
    expect(deleted.home === "delete", `delete home is ${deleted.home}`, problems);
    expect(
      !deleted.vetoReasons.includes("internal_sender"),
      `delete vetoes are ${deleted.vetoReasons.join(",") || "(none)"}`,
      problems,
    );
    expect(
      !escalationReasons(deleteProposal, saw as ReaderModelInput).includes(
        "delete_internal_sender",
      ),
      "delete routing treats the sender as internal",
      problems,
    );
    if (problems.length > 0) {
      throw new Error(`${label}:\n- ${problems.join("\n- ")}`);
    }
  }

  await check("external single-at sender is not internal", async () => {
    await expectExternal("external", await pullGmail("external-1", EXTERNAL_HEADER));
  });

  await check("real colleague with one at-sign stays internal", async () => {
    const stored = await persist(await pullGmail("colleague-1", COLLEAGUE_HEADER));
    const address = sender(stored.conversation);
    assert.equal(address, "casey@rditrials.com");
    assert.equal(counterpartyOf(address, OWN_DOMAIN), "internal");
    assert.equal(isInternal(stored.conversation.messages[0], OWN_DOMAIN), true);
    const lanes = shapeThread(stored.conversation, OWN_DOMAIN, OWN_EMAIL);
    assert.equal(lanes[0]?.kind, "branch");
    assert.match(rendered(stored.conversation), /INTERNAL/);
    let saw: ReaderModelInput | null = null;
    const decision = await readConversation({
      accountId,
      conversationId: stored.conversationId,
      conversation: stored.conversation,
      context: { ...context, matters: [] },
      model: async (input) => {
        saw = input;
        return deleteProposal;
      },
    });
    assert.equal((saw as ReaderModelInput).routingFacts.senderIsInternal, true);
    assert.match(
      (saw as ReaderModelInput).contextText,
      /inside your organization/,
    );
    assert.equal(decision.home, "record");
    assert.ok(decision.vetoReasons.includes("internal_sender"));
  });

  await check("gmail angle-bracket from with a second at-sign is external", async () => {
    await expectExternal("gmail forged", await pullGmail("forged-gmail", FORGED_HEADER));
  });

  await check("quoted local-part at an outside domain is external", async () => {
    await expectExternal("quoted", await pullGmail("forged-quoted", QUOTED_HEADER));
  });

  await check("graph address with a second at-sign is external", async () => {
    await expectExternal(
      "outlook forged",
      await pullOutlook("forged-outlook", FORGED_EMAIL),
    );
  });

  await check("legacy gmail fetch does not attach an internal matter", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (!u.includes("/users/me/messages/legacy-forged?format=full")) {
        throw new Error(`unexpected legacy fetch ${u}`);
      }
      return json({
        id: "legacy-forged",
        threadId: "legacy-forged",
        snippet: "Pat onboarding notes",
        internalDate: "1750000000000",
        labelIds: ["INBOX"],
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: FORGED_HEADER },
            { name: "To", value: OWN_EMAIL },
            { name: "Subject", value: "Notes" },
          ],
          body: { data: b64url("Notes for the file.") },
        },
      });
    };
    try {
      const message = await getGmailMessage("test-access-token", "legacy-forged");
      const compiled = compileEmailContext(
        {
          fromEmail: message.fromEmail,
          fromName: message.fromName,
          subject: "Notes",
          snippet: "Pat onboarding notes",
        },
        {
          accountEmail: OWN_EMAIL,
          ownDomain: OWN_DOMAIN,
          priorMatters: [
            { id: "matter-pat", title: "Pat onboarding review" },
          ],
        },
      );
      assert.doesNotMatch(compiled.text, /LIKELY MATTER/);
      assert.doesNotMatch(compiled.text, /inside your organization/);
    } finally {
      globalThis.fetch = original;
    }
  });

  await check("legacy external sender does not match on the local part", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = async () =>
      json({
        id: "legacy-external",
        threadId: "legacy-external",
        snippet: "Pat onboarding notes",
        internalDate: "1750000000000",
        labelIds: ["INBOX"],
        payload: {
          mimeType: "text/plain",
          headers: [
            { name: "From", value: EXTERNAL_HEADER },
            { name: "Subject", value: "Notes" },
          ],
          body: { data: b64url("Notes for the file.") },
        },
      });
    try {
      const message = await getGmailMessage("test-access-token", "legacy-external");
      const compiled = compileEmailContext(
        {
          fromEmail: message.fromEmail,
          fromName: message.fromName,
          subject: "Notes",
          snippet: "Pat onboarding notes",
        },
        {
          accountEmail: OWN_EMAIL,
          ownDomain: OWN_DOMAIN,
          priorMatters: [
            { id: "matter-pat", title: "Pat onboarding review" },
          ],
        },
      );
      assert.doesNotMatch(compiled.text, /LIKELY MATTER/);
    } finally {
      globalThis.fetch = original;
    }
  });
} finally {
  await db.stop();
}

if (failures.length > 0) {
  console.error(`\n${failures.length} assertion(s) failed:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log("internal-sender-bypass: OK");
