/**
 * Outside senders must not appear as the reserved self label "You".
 *
 * These assertions fail while a display name of You, or a comma-form name
 * whose token after the comma is You, is copied into a list label, a thread
 * summary, or the participant tokens. They pass once that word is produced
 * only from an address comparison with the signed-in mailbox.
 */
import assert from "node:assert/strict";
import { collapseThreads } from "../src/lib/inbox/thread-collapse.ts";
import { getGmailMessage } from "../src/lib/mail/gmail.ts";
import { listGraphFolder } from "../src/lib/mail/graph.ts";
import { GmailProvider } from "../src/lib/v2/providers/gmail.ts";
import { OutlookProvider } from "../src/lib/v2/providers/outlook.ts";
import type { Conversation, Message } from "../src/lib/v2/providers/types.ts";
import { mailboxListLabel } from "../src/lib/v3/mailbox/list-label.ts";
import {
  participants,
  shapeThread,
  summariseThread,
  type Turn,
} from "../src/lib/v3/reader/thread-shape.ts";

const OWN = "owner@rditrials.com";
const OWN_DOMAIN = "rditrials.com";
const ATTACKER = "attacker@outside.example";

function b64url(s: string): string {
  return Buffer.from(s, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function gmailThread(id: string, from: string, to: string) {
  return {
    id,
    messages: [
      {
        id: `${id}-m`,
        threadId: id,
        snippet: "please review",
        labelIds: ["INBOX", "UNREAD"],
        internalDate: "1700000000000",
        payload: {
          headers: [
            { name: "From", value: from },
            { name: "To", value: to },
            { name: "Subject", value: "Invoice" },
          ],
          mimeType: "text/plain",
          body: { data: b64url("Please look at this.") },
        },
      },
    ],
  };
}

const gmailThreads: Record<string, ReturnType<typeof gmailThread>> = {
  impostor: gmailThread(
    "impostor",
    `You <${ATTACKER}>`,
    `Owner <${OWN}>`,
  ),
  "comma-legacy": gmailThread(
    "comma-legacy",
    `"Ada, You" <${ATTACKER}>`,
    `Owner <${OWN}>`,
  ),
  self: gmailThread(
    "self",
    `Owner Person <${OWN}>`,
    `Ada Example <${ATTACKER}>`,
  ),
};

function graphMessage(
  id: string,
  conversationId: string,
  name: string,
  address: string,
  received: string,
) {
  return {
    id,
    conversationId,
    subject: "Invoice",
    bodyPreview: "please review",
    receivedDateTime: received,
    isRead: false,
    from: { emailAddress: { name, address } },
    toRecipients: [{ emailAddress: { name: "Owner", address: OWN } }],
  };
}

const fetchImpl: typeof fetch = async (url) => {
  const u = String(url);
  const threadId = u.match(/\/threads\/([^?]+)/)?.[1];
  if (threadId && gmailThreads[threadId]) {
    return new Response(JSON.stringify(gmailThreads[threadId]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  const messageId = u.match(/\/messages\/([^?]+)/)?.[1];
  if (messageId) {
    const id = messageId.replace(/-m$/, "");
    const msg = gmailThreads[id]?.messages[0];
    if (msg) {
      return new Response(JSON.stringify(msg), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
  }
  if (u.includes("graph.microsoft.com") && u.includes("/messages")) {
    const decoded = decodeURIComponent(u);
    if (decoded.includes("conversationId eq")) {
      const id = decoded.match(/conversationId eq '([^']+)'/)?.[1];
      const value =
        id === "outlook-you"
          ? [
              graphMessage(
                "oy",
                "outlook-you",
                "You",
                ATTACKER,
                "2026-01-02T00:00:00.000Z",
              ),
            ]
          : id === "outlook-comma"
            ? [
                graphMessage(
                  "oc",
                  "outlook-comma",
                  "Ada, You",
                  ATTACKER,
                  "2026-01-02T00:00:00.000Z",
                ),
              ]
            : [];
      return new Response(JSON.stringify({ value }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({
        value: [
          graphMessage(
            "g1",
            "graph-thread",
            "Ada Example",
            "ada@outside.example",
            "2026-01-01T00:00:00.000Z",
          ),
          graphMessage(
            "g2",
            "graph-thread",
            "Ada, You",
            ATTACKER,
            "2026-01-02T00:00:00.000Z",
          ),
          graphMessage(
            "g3",
            "graph-exact",
            "You",
            ATTACKER,
            "2026-01-03T00:00:00.000Z",
          ),
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }
  return new Response("not found", { status: 404 });
};

function turns(conversation: Conversation): Turn[] {
  return shapeThread(conversation, OWN_DOMAIN, OWN).filter(
    (lane): lane is Turn => lane.kind === "turn",
  );
}

const failures: string[] = [];

function check(run: () => void) {
  try {
    run();
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }
}

function assertNotSelfLabel(label: string, where: string) {
  assert.notEqual(
    label,
    "You",
    `${where} must not use the reserved self label for an outside sender`,
  );
}

function assertTokensAreNotSelf(tokens: string[] | undefined, where: string) {
  for (const token of tokens ?? []) {
    assert.notEqual(
      token,
      "You",
      `${where} must not list an outside sender as You`,
    );
  }
}

const previousFetch = globalThis.fetch;
globalThis.fetch = fetchImpl;

const gmail = new GmailProvider({
  accessToken: "placeholder-token",
  accountEmail: OWN,
  fetchImpl,
});
const outlook = new OutlookProvider({
  accessToken: "placeholder-token",
  accountEmail: OWN,
  fetchImpl,
});

const impostor = await gmail.getConversation("impostor");
const self = await gmail.getConversation("self");
const outlookYou = await outlook.getConversation("outlook-you");
const outlookComma = await outlook.getConversation("outlook-comma");
const legacyYou = await getGmailMessage("placeholder-token", "impostor-m");
const legacyComma = await getGmailMessage("placeholder-token", "comma-legacy-m");
const graphItems = await listGraphFolder("placeholder-token", "inbox", 10);

globalThis.fetch = previousFetch;

const impostorMessage = impostor.messages[0];
assert.ok(impostorMessage, "gmail impostor message");
assert.equal(impostorMessage.from.email, ATTACKER);
assert.equal(impostorMessage.isOutgoing, false);

check(() =>
  assertNotSelfLabel(
    mailboxListLabel({
      latestOutgoing: impostorMessage.isOutgoing,
      fromName: impostorMessage.from.name,
      fromEmail: impostorMessage.from.email,
    }),
    "gmail inbox row",
  ),
);

const impostorTurns = turns(impostor);
assert.equal(impostorTurns.length, 1);
assert.equal(impostorTurns[0].isYou, false);
check(() => assertNotSelfLabel(impostorTurns[0].who, "gmail reader turn"));
check(() =>
  assertNotSelfLabel(
    summariseThread(impostor, OWN_DOMAIN, OWN).waitingOn ?? "",
    "gmail waiting line",
  ),
);
check(() =>
  assertTokensAreNotSelf(
    participants(impostor, OWN_DOMAIN, OWN)
      .filter((person) => person.email === ATTACKER)
      .map((person) => person.name),
    "gmail participants",
  ),
);

const outlookYouMessage = outlookYou.messages[0];
assert.ok(outlookYouMessage, "outlook impostor message");
assert.equal(outlookYouMessage.from.email, ATTACKER);
assert.equal(outlookYouMessage.isOutgoing, false);
check(() =>
  assertNotSelfLabel(
    mailboxListLabel({
      latestOutgoing: outlookYouMessage.isOutgoing,
      fromName: outlookYouMessage.from.name,
      fromEmail: outlookYouMessage.from.email,
    }),
    "outlook inbox row",
  ),
);
const outlookYouTurns = turns(outlookYou);
assert.equal(outlookYouTurns.length, 1);
assert.equal(outlookYouTurns[0].isYou, false);
check(() => assertNotSelfLabel(outlookYouTurns[0].who, "outlook reader turn"));
check(() =>
  assertNotSelfLabel(
    summariseThread(outlookYou, OWN_DOMAIN, OWN).waitingOn ?? "",
    "outlook waiting line",
  ),
);

const outlookCommaMessage = outlookComma.messages[0];
assert.ok(outlookCommaMessage, "outlook comma message");
assert.equal(outlookCommaMessage.isOutgoing, false);
check(() =>
  assertNotSelfLabel(
    mailboxListLabel({
      latestOutgoing: false,
      fromName: outlookCommaMessage.from.name,
      fromEmail: outlookCommaMessage.from.email,
    }),
    "outlook comma inbox row",
  ),
);
const outlookCommaTurns = turns(outlookComma);
assert.equal(outlookCommaTurns.length, 1);
assert.equal(outlookCommaTurns[0].isYou, false);
check(() =>
  assertNotSelfLabel(outlookCommaTurns[0].who, "outlook comma reader turn"),
);

const selfTurns = turns(self);
assert.equal(selfTurns.length, 1);
assert.equal(selfTurns[0].isYou, true, "the mailbox owner is still You");
assert.equal(selfTurns[0].who, "You");

const legacyExact = collapseThreads([
  {
    id: legacyYou.id,
    threadId: legacyYou.threadId,
    receivedAt: legacyYou.receivedAt,
    fromEmail: legacyYou.fromEmail,
    fromName: legacyYou.fromName,
  },
]);
assert.notEqual(legacyExact[0]?.fromEmail.toLowerCase(), OWN);
check(() =>
  assertNotSelfLabel(legacyExact[0]?.fromName ?? "", "legacy one-sender row"),
);
check(() =>
  assertTokensAreNotSelf(
    legacyExact[0]?.threadSenders,
    "legacy one-sender summary",
  ),
);

const legacySplit = collapseThreads([
  {
    id: "ada",
    threadId: legacyComma.threadId,
    receivedAt: "2026-01-01T00:00:00.000Z",
    fromEmail: "ada@outside.example",
    fromName: "Ada Example",
  },
  {
    id: legacyComma.id,
    threadId: legacyComma.threadId,
    receivedAt: legacyComma.receivedAt,
    fromEmail: legacyComma.fromEmail,
    fromName: legacyComma.fromName,
  },
]);
check(() =>
  assertTokensAreNotSelf(
    legacySplit[0]?.threadSenders,
    "legacy comma participant summary",
  ),
);

assert.equal(graphItems.length, 3, "graph list returned the attacker messages");
const graphByThread = new Map<string, Message[]>();
for (const item of graphItems) {
  const list = graphByThread.get(item.threadId) ?? [];
  list.push({
    providerMessageId: item.id,
    from: { email: item.fromEmail, name: item.fromName },
    to: [],
    cc: [],
    sentAt: item.receivedAt,
    snippet: item.snippet,
    bodyHtml: null,
    bodyText: null,
    isUnread: item.isUnread,
    isOutgoing: item.fromEmail.toLowerCase() === OWN,
    attachments: [],
  });
  graphByThread.set(item.threadId, list);
}

const graphComma = collapseThreads(
  (graphByThread.get("graph-thread") ?? []).map((message) => ({
    id: message.providerMessageId,
    threadId: "graph-thread",
    receivedAt: message.sentAt,
    fromEmail: message.from.email,
    fromName: message.from.name ?? "",
  })),
);
check(() =>
  assertTokensAreNotSelf(
    graphComma[0]?.threadSenders,
    "graph comma participant summary",
  ),
);

const graphExact = collapseThreads(
  (graphByThread.get("graph-exact") ?? []).map((message) => ({
    id: message.providerMessageId,
    threadId: "graph-exact",
    receivedAt: message.sentAt,
    fromEmail: message.from.email,
    fromName: message.from.name ?? "",
  })),
);
assert.notEqual(graphExact[0]?.fromEmail.toLowerCase(), OWN);
check(() =>
  assertNotSelfLabel(graphExact[0]?.fromName ?? "", "graph one-sender row"),
);

assert.equal(
  failures.length,
  0,
  `outside sender was labeled You:\n${failures.join("\n")}`,
);

console.log("self-label-impersonation: OK");
