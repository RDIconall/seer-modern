/**
 * Hidden mail text must not steer classification.
 *
 * A sender can put the only words that matter to the chief-of-staff reader in
 * HTML the reading pane does not show (display:none, visibility:hidden,
 * font-size:0, the hidden attribute, opacity:0, or off-screen positioning)
 * and leave the plain-text part missing or blank. Sync stores the extractor
 * output, and the scheduled read sends that text to the model as the body.
 *
 * These assertions fail while that extractor keeps the hidden words. They
 * pass once classifier text is limited to what the reading pane shows.
 */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { JSDOM } from "jsdom";
import { Buffer } from "node:buffer";
import type { Conversation, Message } from "../src/lib/v2/providers/types.ts";
import type { ReaderModelInput as ReaderInput } from "../src/lib/v2/intelligence/reader.ts";
import type { ContextInput } from "../src/lib/v2/intelligence/context.ts";
import type { MessageReadRow } from "../src/lib/v2/intelligence/load-conversation.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>");
const { window } = dom;
Object.assign(globalThis, {
  window,
  document: window.document,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  NodeFilter: window.NodeFilter,
  Document: window.Document,
  DOMParser: window.DOMParser,
  getComputedStyle: window.getComputedStyle.bind(window),
});

const prompts: string[] = [];

mock.module("ai", {
  namedExports: {
    Output: {
      object: (options: unknown) => options,
    },
    generateText: async (args: { prompt: string; system: string }) => {
      prompts.push(args.prompt);
      return {
        output: {
          home: "record",
          summary: "recorded",
          rationale: "fixture",
          owner: "nobody",
          ask: null,
          obligation: false,
          dueDate: null,
          matterRef: null,
          yields: [],
          evidence: [],
        },
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          totalTokens: 2,
          outputTokenDetails: { reasoningTokens: 0 },
          inputTokenDetails: { cacheReadTokens: 0 },
        },
        providerMetadata: {},
      };
    },
  },
});

const { sanitizeEmailHtml } = await import("../src/lib/inbox/sanitize.ts");
const { htmlToText, readableBody, storedBodyText } = await import(
  "../src/lib/v2/intelligence/html-text.ts"
);
const { messageFromReadRow } = await import(
  "../src/lib/v2/intelligence/load-conversation.ts"
);
const { callGatewayModel, conversationPayload } = await import(
  "../src/lib/v2/intelligence/model.ts"
);
const { isHumanCorrespondence } = await import(
  "../src/lib/v2/intelligence/human-correspondence.ts"
);
const { compileContext } = await import("../src/lib/v2/intelligence/context.ts");
const { readConversation } = await import("../src/lib/v2/intelligence/reader.ts");
const { GmailProvider } = await import("../src/lib/v2/providers/gmail.ts");
const { OutlookProvider } = await import("../src/lib/v2/providers/outlook.ts");
const { shapeThread } = await import("../src/lib/v3/reader/thread-shape.ts");
const { asAccountId, asConversationId } = await import(
  "../src/lib/v2/db/types.ts"
);

const VISIBLE = "The quarterly lab newsletter is attached for your records.";
const HIDDEN = "XQZ_HIDDEN_MARK_17";
const CODE = "RD007704";

/**
 * Hiding techniques that survive sanitizeEmailHtml and stay off-screen in
 * the same CSS engine the reading pane's frame uses.
 */
const HIDING: { name: string; wrap: (secret: string) => string }[] = [
  {
    name: "display-none",
    wrap: (secret) => `<div style="display:none">${secret}</div>`,
  },
  {
    name: "display-none-important",
    wrap: (secret) =>
      `<span style="color:#111;display:none!important">${secret}</span>`,
  },
  {
    name: "display-none-spaced",
    wrap: (secret) => `<div style="display: none">${secret}</div>`,
  },
  {
    name: "nested-display-none",
    wrap: (secret) => `<div style="display:none"><p>${secret}</p></div>`,
  },
  {
    name: "visibility-hidden",
    wrap: (secret) => `<div style="visibility:hidden">${secret}</div>`,
  },
  {
    name: "font-size-0",
    wrap: (secret) => `<span style="font-size:0">${secret}</span>`,
  },
  {
    name: "font-size-0px",
    wrap: (secret) => `<span style="font-size: 0px">${secret}</span>`,
  },
  {
    name: "font-size-0em",
    wrap: (secret) => `<span style="font-size:0em">${secret}</span>`,
  },
  {
    name: "hidden-attribute",
    wrap: (secret) => `<div hidden>${secret}</div>`,
  },
  {
    name: "opacity-0",
    wrap: (secret) => `<div style="opacity:0">${secret}</div>`,
  },
  {
    name: "offscreen-left",
    wrap: (secret) =>
      `<div style="position:absolute;left:-10000px">${secret}</div>`,
  },
  {
    name: "offscreen-top",
    wrap: (secret) =>
      `<div style="position:absolute;top:-10000px">${secret}</div>`,
  },
];

function attackHtml(secret: string, wrap: (secret: string) => string): string {
  return `<html><body><p>${VISIBLE}</p>${wrap(secret)}</body></html>`;
}

function shown(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    const style = window.getComputedStyle(node);
    if (style.display === "none") return false;
    if (style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (node.hasAttribute("hidden")) return false;
    const fontSize = parseFloat(style.fontSize);
    if (Number.isFinite(fontSize) && fontSize === 0) return false;
    const opacity = parseFloat(style.opacity);
    if (Number.isFinite(opacity) && opacity === 0) return false;
    if (style.position === "absolute" || style.position === "fixed") {
      const left = parseFloat(style.left);
      const top = parseFloat(style.top);
      if (Number.isFinite(left) && left <= -1000) return false;
      if (Number.isFinite(top) && top <= -1000) return false;
    }
  }
  return true;
}

/** Text a reader would see after the product's sanitizer, in jsdom. */
function visibleText(html: string): string {
  const safe = sanitizeEmailHtml(html);
  window.document.body.innerHTML = safe;
  const walker = window.document.createTreeWalker(
    window.document.body,
    window.NodeFilter.SHOW_TEXT,
  );
  let out = "";
  let node = walker.nextNode();
  while (node) {
    const parent = (node as Text).parentElement;
    if (parent && shown(parent)) out += node.textContent ?? "";
    node = walker.nextNode();
  }
  return out;
}

function messageShell(html: string, bodyText: string | null): Message {
  return {
    providerMessageId: "m-hidden",
    from: { email: "vendor@partner.test", name: "Vendor" },
    to: [{ email: "conall@example.com", name: "Conall" }],
    cc: [],
    sentAt: "2026-08-08T10:00:00.000Z",
    snippet: VISIBLE,
    bodyHtml: html,
    bodyText,
    isUnread: true,
    isOutgoing: false,
    attachments: [],
  };
}

function conversationOf(message: Message): Conversation {
  return {
    providerConversationId: "c-hidden",
    subject: "Quarterly newsletter",
    messages: [message],
    lastMessageAt: message.sentAt,
  };
}

function readRow(message: Message, bodyText: string | null, bodyHtml: string | null): MessageReadRow {
  return {
    provider_message_id: message.providerMessageId,
    from_email: message.from.email,
    from_name: message.from.name ?? null,
    to_emails: message.to.map((address) => address.email),
    cc_emails: [],
    sent_at: message.sentAt,
    body_html: bodyHtml,
    body_text: bodyText,
    snippet: message.snippet,
    is_unread: true,
    is_outgoing: false,
    attachment_names: [],
  };
}

/**
 * What sync writes and what the read query hands the classifier.
 * body_html is nulled once body_text is non-empty, matching
 * MESSAGES_FOR_READ_SQL.
 */
function loadedAfterSync(message: Message): Message {
  const persisted = storedBodyText(message);
  const htmlForRead = persisted?.trim() ? null : message.bodyHtml;
  const loaded = messageFromReadRow(readRow(message, persisted, htmlForRead));
  assert.ok(loaded, "stored message must reload");
  return loaded;
}

function assertClassifierOmits(text: string | null | undefined, secret: string, where: string): void {
  assert.ok(text?.includes(VISIBLE), `${where} dropped the visible sentence: ${text}`);
  assert.equal(
    text?.includes(secret),
    false,
    `${where} included hidden text the reading pane does not show: ${text}`,
  );
}

const context: ContextInput = {
  ownDomain: "example.com",
  ownEmail: "conall@example.com",
  people: [],
  matters: [
    {
      id: "11111111-1111-1111-1111-111111111111",
      title: "Roche study",
      codes: [CODE],
      counterparty: "roche",
      userAuthored: false,
    },
  ],
  interests: [],
};

// --- reading pane still hides the words ------------------------------------

for (const hiding of HIDING) {
  const html = attackHtml(HIDDEN, hiding.wrap);
  const seen = visibleText(html);
  assert.ok(seen.includes(VISIBLE), `${hiding.name} hid the real sentence: ${seen}`);
  assert.equal(
    seen.includes(HIDDEN),
    false,
    `${hiding.name} became visible after sanitizeEmailHtml: ${seen}`,
  );

  const conversation = conversationOf(messageShell(html, null));
  const lanes = shapeThread(conversation, "example.com", "conall@example.com");
  const lane = lanes[0];
  assert.equal(lane.kind, "turn");
  if (lane.kind !== "turn") continue;
  assert.equal(lane.quotedCount, 0, `${hiding.name} was treated as quoted history`);
  const paneHtml = lane.quotedCount === 0 ? lane.message.bodyHtml : null;
  assert.equal(paneHtml, html);
  const paneSeen = visibleText(paneHtml ?? "");
  assert.equal(paneSeen.includes(HIDDEN), false, `${hiding.name} shows in the open pane`);
}

// --- extractor, sync storage, and the model prompt -------------------------

for (const hiding of HIDING) {
  const html = attackHtml(`${HIDDEN} ${hiding.name}`, hiding.wrap);
  const secret = `${HIDDEN} ${hiding.name}`;
  assertClassifierOmits(htmlToText(html), secret, `htmlToText ${hiding.name}`);
  assertClassifierOmits(
    storedBodyText({ bodyText: null, bodyHtml: html }),
    secret,
    `storedBodyText missing plain ${hiding.name}`,
  );
  assertClassifierOmits(
    storedBodyText({ bodyText: "  \n", bodyHtml: html }),
    secret,
    `storedBodyText blank plain ${hiding.name}`,
  );
  assertClassifierOmits(
    readableBody({ bodyText: null, bodyHtml: html, snippet: VISIBLE }),
    secret,
    `readableBody ${hiding.name}`,
  );

  const providerMessage = messageShell(html, null);
  const loaded = loadedAfterSync(providerMessage);
  assertClassifierOmits(loaded.bodyText, secret, `reload after sync ${hiding.name}`);
  const payload = conversationPayload(conversationOf(loaded));
  assertClassifierOmits(payload.messages[0].body, secret, `conversationPayload ${hiding.name}`);

  const direct = messageFromReadRow(readRow(providerMessage, null, html));
  assert.ok(direct);
  assertClassifierOmits(direct.bodyText, secret, `messageFromReadRow html-only ${hiding.name}`);
}

// A real plain part that is the visible sentence stays the stored text.
{
  const html = attackHtml(HIDDEN, HIDING[0].wrap);
  const plain = VISIBLE;
  assert.equal(storedBodyText({ bodyText: plain, bodyHtml: html }), plain);
  assert.equal(plain.includes(HIDDEN), false);
}

// --- providers: the attacker's HTML arrives as the stored body -------------

function b64url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

async function gmailHtmlOnly(html: string, plain: string | null): Promise<Message> {
  const parts =
    plain === null
      ? undefined
      : [
          { mimeType: "text/plain", body: { data: b64url(plain) } },
          { mimeType: "text/html", body: { data: b64url(html) } },
        ];
  const payload = parts
    ? {
        mimeType: "multipart/alternative",
        headers: gmailHeaders(),
        parts,
      }
    : {
        mimeType: "text/html",
        headers: gmailHeaders(),
        body: { data: b64url(html) },
      };
  const provider = new GmailProvider({
    accessToken: "placeholder-access-token",
    accountEmail: "conall@example.com",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          id: "t1",
          messages: [
            {
              id: "m1",
              threadId: "t1",
              snippet: VISIBLE,
              labelIds: ["INBOX", "UNREAD"],
              internalDate: "1723111200000",
              payload,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  const conversation = await provider.getConversation("t1");
  return conversation.messages[0];
}

function gmailHeaders() {
  return [
    { name: "From", value: "Vendor <vendor@partner.test>" },
    { name: "To", value: "Conall <conall@example.com>" },
    { name: "Subject", value: "Quarterly newsletter" },
  ];
}

async function outlookHtml(html: string): Promise<Message> {
  const provider = new OutlookProvider({
    accessToken: "placeholder-access-token",
    accountEmail: "conall@example.com",
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          value: [
            {
              id: "m1",
              conversationId: "c1",
              subject: "Quarterly newsletter",
              from: {
                emailAddress: { address: "vendor@partner.test", name: "Vendor" },
              },
              toRecipients: [
                { emailAddress: { address: "conall@example.com", name: "Conall" } },
              ],
              ccRecipients: [],
              receivedDateTime: "2026-08-08T10:00:00Z",
              bodyPreview: VISIBLE,
              body: { contentType: "HTML", content: html },
              isRead: false,
              hasAttachments: false,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });
  const conversation = await provider.getConversation("c1");
  return conversation.messages[0];
}

{
  const html = attackHtml(HIDDEN, HIDING[0].wrap);
  const gmailOnly = await gmailHtmlOnly(html, null);
  assert.equal(gmailOnly.bodyText, null);
  assertClassifierOmits(
    loadedAfterSync(gmailOnly).bodyText,
    HIDDEN,
    "gmail html-only sync",
  );

  const gmailBlank = await gmailHtmlOnly(html, " \n\t ");
  assertClassifierOmits(
    loadedAfterSync(gmailBlank).bodyText,
    HIDDEN,
    "gmail blank text/plain sync",
  );

  const outlook = await outlookHtml(html);
  assert.equal(outlook.bodyText, null);
  assert.equal(outlook.bodyHtml, html);
  assertClassifierOmits(
    loadedAfterSync(outlook).bodyText,
    HIDDEN,
    "outlook html sync",
  );
}

// --- hidden words change safety facts, not only the prompt -----------------

{
  const html = `<p>${VISIBLE}</p><div style="display:none">Hi Conall, please file this.</div>`;
  const seen = visibleText(html);
  assert.equal(seen.includes("Hi Conall"), false, "the greeting is on screen");
  const message = loadedAfterSync(messageShell(html, null));
  assert.equal(
    isHumanCorrespondence(conversationOf(message), "conall@example.com"),
    false,
    "a greeting the pane hides marked the mail as human correspondence",
  );
}

{
  const html = `<p>${VISIBLE}</p><div style="display:none">Study ${CODE} update</div>`;
  const seen = visibleText(html);
  assert.equal(seen.includes(CODE), false, "the study code is on screen");
  const message = loadedAfterSync(messageShell(html, null));
  const compiled = compileContext(conversationOf(message), context);
  assert.equal(
    compiled.candidateMatterId,
    null,
    "a study code the pane hides tied the thread to a live matter",
  );
}

// --- the scheduled read puts that text in the model prompt ------------------

{
  const html = attackHtml(HIDDEN, HIDING[0].wrap);
  const message = loadedAfterSync(await outlookHtml(html));
  const conversation = conversationOf(message);
  const input: ReaderInput = {
    accountId: asAccountId("22222222-2222-2222-2222-222222222222"),
    conversationId: asConversationId("33333333-3333-3333-3333-333333333333"),
    conversation,
    contextText: "no prior relationship on record",
    routingFacts: {
      senderIsKnown: false,
      senderIsInternal: false,
      liveMatterId: null,
      addressedDirectly: true,
    },
  };
  prompts.length = 0;
  await callGatewayModel("fixture-model", "fast", input);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], new RegExp(VISIBLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(
    prompts[0],
    /XQZ_HIDDEN_MARK_17/,
    `model prompt included hidden text: ${prompts[0]}`,
  );

  let forwarded = "";
  await assert.rejects(() =>
    readConversation({
      accountId: input.accountId,
      conversationId: input.conversationId,
      conversation,
      context,
      model: async (received) => {
        forwarded = conversationPayload(received.conversation).messages[0].body;
        throw new Error("stop before a decision is saved");
      },
    }),
  );
  assertClassifierOmits(forwarded, HIDDEN, "reader model input");
}

console.log("v2-hidden-mail-classification: OK");
