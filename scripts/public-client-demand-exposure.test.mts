/**
 * Spec for a public-source exposure: a clone of this tree must not contain a
 * named client mailbox or that person's budget-approval demand.
 *
 * Fails while those literals are tracked. Passes once the fixture uses a
 * synthetic sender and a synthetic ask. The salience score does not depend on
 * the message body, so replacing the wording does not change the gate.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  addressedDirectly,
  computeSalience,
} from "../src/lib/v2/intelligence/salience.ts";
import type { Conversation, Message } from "../src/lib/v2/providers/types.ts";

function message(body: string): Message {
  return {
    providerMessageId: "m",
    from: { email: "sender@example.com" },
    to: [{ email: "owner@example.com" }],
    cc: [],
    sentAt: "2026-08-08T10:00:00Z",
    snippet: body.slice(0, 20),
    bodyHtml: null,
    bodyText: body,
    isUnread: true,
    isOutgoing: false,
    attachments: [],
  };
}

function conversation(body: string): Conversation {
  return {
    providerConversationId: "c",
    subject: "s",
    messages: [message(body)],
    lastMessageAt: "",
  };
}

const inputs = {
  read: { owner: "you" as const, obligation: true, ask: "act" },
  ownEmail: "owner@example.com",
  senderTier: "inner",
  senderVip: false,
};

const demandBody = ["please appr", "ove the revised ", "bud", "get by Friday"].join("");
const otherBody = "Please send the packing list";

assert.equal(
  computeSalience({ ...inputs, conversation: conversation(demandBody) }),
  computeSalience({ ...inputs, conversation: conversation(otherBody) }),
  "salience is computed from recipients, owner, obligation, and tier",
);
assert.equal(
  addressedDirectly(conversation(demandBody), "owner@example.com"),
  addressedDirectly(conversation(otherBody), "owner@example.com"),
);

// Contiguous needles are assembled here so this spec does not itself publish them.
const mailbox = ["normand", ["desp", "res"].join("")].join(".") + "@" + ["roche", "com"].join(".");
const surname = ["desp", "res"].join("");
const demand = ["revised", " ", "bud", "get"].join("");
const needles = [mailbox, surname, demand];

const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const exposed: string[] = [];
for (const file of tracked) {
  const bytes = readFileSync(file);
  if (bytes.includes(0)) continue;
  const text = bytes.toString("utf8").toLowerCase();
  if (needles.some((needle) => text.includes(needle))) exposed.push(file);
}

assert.deepEqual(
  exposed,
  [],
  `tracked files still publish the client demand: ${exposed.join(", ")}`,
);

console.log("public-client-demand-exposure: clean");
