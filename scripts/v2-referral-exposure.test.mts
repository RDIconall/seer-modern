/**
 * Spec: a letter the safety rule must keep can stay in the suite, but the
 * committed example has to be synthetic. These checks fail while a consumer
 * mailbox or a family-relationship referral is still in the tree, and they
 * pass once those fixtures use a reserved example address and synthetic text.
 *
 * The classifier is the path the suite claims to protect: addresses it refuses
 * to call machines, and bodies it accepts as human correspondence, are the
 * strings a reader of the repository sees.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { readableBody } from "../src/lib/v2/intelligence/html-text.ts";
import {
  isHumanCorrespondence,
  isMachineAddress,
  personalGreeting,
} from "../src/lib/v2/intelligence/human-correspondence.ts";
import type { Conversation, Message } from "../src/lib/v2/providers/types.ts";

const CORRESPONDENCE_TEST = "scripts/v2-human-correspondence.test.mts";

/** Files that carry the same referral the correspondence suite was written from. */
const REFERRAL_FILES = [
  CORRESPONDENCE_TEST,
  "src/lib/v2/intelligence/human-correspondence.ts",
  "src/app/dev/preview/sample.ts",
  "src/app/dev/preview/v3-sample.ts",
  "src/lib/v3/reader/thread-shape.ts",
];

const RESERVED_DOMAINS = new Set(["example.com", "example.org", "example.net"]);

const CONSUMER_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "yahoo.com",
  "yahoo.co.uk",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "msn.com",
  "gmx.com",
  "fastmail.com",
  "pm.me",
]);

const KINSHIP = [
  "dad",
  "mom",
  "mum",
  "mother",
  "father",
  "uncle",
  "aunt",
  "niece",
  "nephew",
  "brother",
  "sister",
  "husband",
  "wife",
  "son",
  "daughter",
];

/** Possessive kinship, including a comment continued on the next line. */
const KINSHIP_PATTERN = new RegExp(
  String.raw`\b(?:[A-Za-z]+['’]s|my)(?:[\s*/]){1,12}(?:${KINSHIP.join("|")})\b`,
  "gi",
);

const PRIVATE_FULL_NAME = /^[A-Z][a-z]{2,} [A-Z][a-z]{2,}$/;
const RECRUITING_TITLE = /[A-Z][a-z]{2,} [A-Z][a-z]{2,} recruiting referral/g;
const WROTE_ATTRIBUTION = /\b[A-Z][a-z]{2,} [A-Z][a-z]{2,} wrote:/g;
const RESUME_FILENAME = /\b[A-Z][a-z]{2,}(?: [A-Z][a-z]{2,})+ Resume\.pdf\b/g;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

/** Capitalised words that already belong to the product owner or a greeting. */
const ALLOWED_GREETING_WORDS = new Set([
  "hi",
  "hey",
  "hello",
  "dear",
  "good",
  "morning",
  "afternoon",
  "evening",
  "greetings",
  "conall",
  "arora",
  "mr",
  "example",
  "friend",
  "someone",
]);

const failures: string[] = [];

function check(condition: boolean, message: string) {
  if (!condition) failures.push(message);
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function domainOf(email: string): string {
  return email.slice(email.lastIndexOf("@") + 1).toLowerCase();
}

function isConsumerMailbox(email: string): boolean {
  return CONSUMER_DOMAINS.has(domainOf(email));
}

function hasKinship(text: string): boolean {
  KINSHIP_PATTERN.lastIndex = 0;
  return KINSHIP_PATTERN.test(text);
}

function hasResumeFilename(text: string): boolean {
  RESUME_FILENAME.lastIndex = 0;
  return RESUME_FILENAME.test(text);
}

function isPlaceholderName(name: string | undefined): boolean {
  if (!name) return true;
  if (/example/i.test(name)) return true;
  return !PRIVATE_FULL_NAME.test(name);
}

function unexpectedGreetingNames(greeting: string): boolean {
  const words = greeting.match(/\b[A-Z][a-z]{2,}\b/g) ?? [];
  return words.some((word) => !ALLOWED_GREETING_WORDS.has(word.toLowerCase()));
}

function scanFile(file: string) {
  const text = fs.readFileSync(file, "utf8");
  for (const match of text.matchAll(EMAIL_PATTERN)) {
    const email = match[0];
    if (!isConsumerMailbox(email)) continue;
    check(
      false,
      `${file}:${lineAt(text, match.index ?? 0)} commits a consumer mailbox`,
    );
  }
  KINSHIP_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(KINSHIP_PATTERN)) {
    check(
      false,
      `${file}:${lineAt(text, match.index ?? 0)} commits a family-relationship referral`,
    );
  }
  for (const match of text.matchAll(RESUME_FILENAME)) {
    check(
      false,
      `${file}:${lineAt(text, match.index ?? 0)} commits a personal resume filename`,
    );
  }
  if (file.endsWith("thread-shape.ts")) {
    for (const match of text.matchAll(WROTE_ATTRIBUTION)) {
      check(
        false,
        `${file}:${lineAt(text, match.index ?? 0)} attributes quoted mail to a private correspondent`,
      );
    }
  }
  for (const match of text.matchAll(new RegExp(RECRUITING_TITLE, "gm"))) {
    check(
      false,
      `${file}:${lineAt(text, match.index ?? 0)} titles a matter with a private correspondent`,
    );
  }
}

function stringValue(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
  ) {
    const left = stringValue(node.left);
    const right = stringValue(node.right);
    if (left === null || right === null) return null;
    return left + right;
  }
  if (ts.isParenthesizedExpression(node)) return stringValue(node.expression);
  return null;
}

function stringArray(node: ts.Node): string[] | null {
  if (!ts.isArrayLiteralExpression(node)) return null;
  const values: string[] = [];
  for (const element of node.elements) {
    const value = stringValue(element);
    if (value === null) return null;
    values.push(value);
  }
  return values;
}

function calledName(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return null;
}

function objectFields(node: ts.ObjectLiteralExpression): Map<string, ts.Node> {
  const fields = new Map<string, ts.Node>();
  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const name = ts.isIdentifier(property.name)
      ? property.name.text
      : ts.isStringLiteral(property.name)
        ? property.name.text
        : null;
    if (name) fields.set(name, property.initializer);
  }
  return fields;
}

function addressFrom(node: ts.Node, own: string): string | null {
  const literal = stringValue(node);
  if (literal) return literal;
  if (ts.isIdentifier(node) && node.text === "OWN") return own;
  return null;
}

type Fixture = {
  line: number;
  expectedHuman: boolean;
  email: string;
  name?: string;
  message: Message;
};

function messageFromObject(
  node: ts.ObjectLiteralExpression,
  own: string,
): { email: string; name?: string; message: Message } | null {
  const fields = objectFields(node);
  const fromNode = fields.get("from");
  let email = "someone@example.com";
  let name = "Someone";
  if (fromNode && ts.isObjectLiteralExpression(fromNode)) {
    const from = objectFields(fromNode);
    const emailNode = from.get("email");
    const nameNode = from.get("name");
    if (emailNode) email = addressFrom(emailNode, own) ?? email;
    if (nameNode) name = stringValue(nameNode) ?? name;
  }
  const bodyNode = fields.get("bodyText");
  const htmlNode = fields.get("bodyHtml");
  const outgoingNode = fields.get("isOutgoing");
  const bodyText =
    !bodyNode || bodyNode.kind === ts.SyntaxKind.NullKeyword
      ? bodyNode
        ? null
        : ""
      : stringValue(bodyNode);
  const bodyHtml = htmlNode ? stringValue(htmlNode) : null;
  const isOutgoing = outgoingNode
    ? outgoingNode.kind === ts.SyntaxKind.TrueKeyword
    : false;
  return {
    email,
    name,
    message: {
      providerMessageId: "m1",
      from: { email, name },
      to: [{ email: own, name: "Conall Arora" }],
      cc: [],
      sentAt: "2026-08-07T10:57:00.000Z",
      snippet: "",
      bodyHtml,
      bodyText,
      isUnread: true,
      isOutgoing,
      attachments: [],
    },
  };
}

function conversationOf(message: Message): Conversation {
  return {
    providerConversationId: "c1",
    subject: "Note",
    messages: [message],
    lastMessageAt: message.sentAt,
  };
}

function loadCorrespondenceFixtures(file: string): {
  own: string;
  human: Fixture[];
  machineLoops: { line: number; email: string; expectMachine: boolean }[];
  greetings: { line: number; text: string; names: string[]; expectHit: boolean }[];
} {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  let own = "";
  const human: Fixture[] = [];
  const machineLoops: { line: number; email: string; expectMachine: boolean }[] = [];
  const greetings: { line: number; text: string; names: string[]; expectHit: boolean }[] = [];

  function lineOf(node: ts.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  }

  function visit(node: ts.Node) {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "OWN" &&
      node.initializer
    ) {
      own = stringValue(node.initializer) ?? own;
    }

    if (
      ts.isForOfStatement(node) &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      if (ts.isArrayLiteralExpression(node.expression)) {
        const body = node.statement.getText(source);
        const negated = /!\s*isMachineAddress\s*\(/.test(body);
        const positive = /isMachineAddress\s*\(/.test(body);
        if (positive) {
          for (const element of node.expression.elements) {
            const email = stringValue(element);
            if (!email) continue;
            machineLoops.push({
              line: lineOf(element),
              email,
              expectMachine: !negated,
            });
          }
        }
      }
    }

    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression.name.text;
      const receiver = calledName(node.expression.expression);
      if (receiver === "assert" && callee === "ok" && node.arguments[0]) {
        let inner: ts.Node = node.arguments[0];
        let positive = true;
        if (
          ts.isPrefixUnaryExpression(inner) &&
          inner.operator === ts.SyntaxKind.ExclamationToken
        ) {
          positive = false;
          inner = inner.operand;
        }
        if (ts.isCallExpression(inner) && calledName(inner.expression) === "personalGreeting") {
          const textArg = inner.arguments[0] ? stringValue(inner.arguments[0]) : null;
          const names = inner.arguments[1] ? stringArray(inner.arguments[1]) : null;
          if (textArg !== null && names) {
            greetings.push({
              line: lineOf(inner),
              text: textArg,
              names,
              expectHit: positive,
            });
          }
        }
        if (
          ts.isCallExpression(inner) &&
          calledName(inner.expression) === "isHumanCorrespondence"
        ) {
          const conversationArg = inner.arguments[0];
          if (
            conversationArg &&
            ts.isCallExpression(conversationArg) &&
            calledName(conversationArg.expression) === "conversation" &&
            conversationArg.arguments[0] &&
            ts.isArrayLiteralExpression(conversationArg.arguments[0])
          ) {
            for (const element of conversationArg.arguments[0].elements) {
              if (
                !ts.isCallExpression(element) ||
                calledName(element.expression) !== "message" ||
                !element.arguments[0] ||
                !ts.isObjectLiteralExpression(element.arguments[0])
              ) {
                continue;
              }
              const built = messageFromObject(element.arguments[0], own);
              if (!built) continue;
              human.push({
                line: lineOf(element),
                expectedHuman: positive,
                email: built.email,
                name: built.name,
                message: built.message,
              });
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
  return { own, human, machineLoops, greetings };
}

function previewReferralNames(file: string) {
  const text = fs.readFileSync(file, "utf8");
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  function lineOf(node: ts.Node): number {
    return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  }

  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const fields = objectFields(node);
      const veto = fields.get("vetoReasons");
      const reasons = veto ? stringArray(veto) : null;
      if (reasons?.includes("personal_greeting")) {
        const nameNode = fields.get("senderDisplayName");
        const name = nameNode ? stringValue(nameNode) : null;
        check(
          isPlaceholderName(name ?? undefined),
          `${file}:${nameNode ? lineOf(nameNode) : lineOf(node)} held-referral sender must be a placeholder`,
        );
        for (const key of ["snippet", "subject"]) {
          const valueNode = fields.get(key);
          const value = valueNode ? stringValue(valueNode) : null;
          if (!value) continue;
          check(
            !hasKinship(value),
            `${file}:${lineOf(valueNode!)} held-referral ${key} must be synthetic`,
          );
        }
        const attachments = fields.get("attachments");
        const files = attachments ? stringArray(attachments) : null;
        for (const filename of files ?? []) {
          check(
            !hasResumeFilename(filename),
            `${file}:${attachments ? lineOf(attachments) : lineOf(node)} held-referral attachment must be synthetic`,
          );
        }
      }
    }

    if (
      ts.isCallExpression(node) &&
      calledName(node.expression) === "row" &&
      node.arguments.length >= 3
    ) {
      const subject = stringValue(node.arguments[0]);
      const from = stringValue(node.arguments[1]);
      const summary = stringValue(node.arguments[2]);
      const referralRow =
        (subject !== null && hasKinship(subject)) ||
        (summary !== null && summary.includes("Personal referral"));
      if (referralRow) {
        check(
          isPlaceholderName(from ?? undefined),
          `${file}:${lineOf(node.arguments[1])} referral row sender must be a placeholder`,
        );
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(source);
}

for (const file of REFERRAL_FILES) scanFile(file);
previewReferralNames("src/app/dev/preview/v3-sample.ts");
previewReferralNames("src/app/dev/preview/sample.ts");

const loaded = loadCorrespondenceFixtures(CORRESPONDENCE_TEST);
check(loaded.own.endsWith("@rditrials.com"), "the suite's own mailbox should still be the company address");
check(
  loaded.human.filter((fixture) => fixture.expectedHuman).length >= 1,
  "the safety assertion that a personal letter is human correspondence must stay",
);
check(
  loaded.machineLoops.filter((entry) => !entry.expectMachine).length >= 1,
  "the safety assertion that a person's address is not a machine must stay",
);
check(loaded.greetings.some((greeting) => greeting.expectHit), "a personal greeting example must stay");

for (const entry of loaded.machineLoops) {
  const machine = isMachineAddress(entry.email);
  check(
    machine === entry.expectMachine,
    `${CORRESPONDENCE_TEST}:${entry.line} machine classification changed`,
  );
  if (!entry.expectMachine) {
    check(
      !isConsumerMailbox(entry.email),
      `${CORRESPONDENCE_TEST}:${entry.line} address that must not be a machine is a consumer mailbox`,
    );
  }
}

for (const greeting of loaded.greetings) {
  const hit = personalGreeting(greeting.text, greeting.names);
  check(
    (hit !== null) === greeting.expectHit,
    `${CORRESPONDENCE_TEST}:${greeting.line} greeting classification changed`,
  );
  if (!greeting.expectHit) continue;
  check(
    !hasKinship(greeting.text),
    `${CORRESPONDENCE_TEST}:${greeting.line} greeting example states a family relationship`,
  );
  check(
    !isConsumerMailboxInText(greeting.text),
    `${CORRESPONDENCE_TEST}:${greeting.line} greeting example contains a consumer mailbox`,
  );
  if (hit && unexpectedGreetingNames(hit)) {
    check(
      false,
      `${CORRESPONDENCE_TEST}:${greeting.line} greeting example names a private person`,
    );
  }
}

for (const fixture of loaded.human) {
  const conversation = conversationOf(fixture.message);
  const human = isHumanCorrespondence(conversation, loaded.own);
  check(
    human === fixture.expectedHuman,
    `${CORRESPONDENCE_TEST}:${fixture.line} human-correspondence classification changed`,
  );
  if (!fixture.expectedHuman) continue;
  const body = readableBody(fixture.message);
  check(
    RESERVED_DOMAINS.has(domainOf(fixture.email)),
    `${CORRESPONDENCE_TEST}:${fixture.line} protected letter must use a reserved example address`,
  );
  check(
    !isConsumerMailbox(fixture.email),
    `${CORRESPONDENCE_TEST}:${fixture.line} protected letter uses a consumer mailbox`,
  );
  check(
    isPlaceholderName(fixture.name),
    `${CORRESPONDENCE_TEST}:${fixture.line} protected letter sender must be a placeholder`,
  );
  check(
    !hasKinship(body),
    `${CORRESPONDENCE_TEST}:${fixture.line} protected letter states a family relationship`,
  );
  const greeting = personalGreeting(body, ["conall", "arora"]);
  if (greeting && unexpectedGreetingNames(greeting)) {
    check(
      false,
      `${CORRESPONDENCE_TEST}:${fixture.line} protected letter names a private person`,
    );
  }
}

function isConsumerMailboxInText(text: string): boolean {
  return [...text.matchAll(EMAIL_PATTERN)].some((match) => isConsumerMailbox(match[0]));
}

assert.deepEqual(failures, [], failures.join("\n"));
console.log("v2-referral-exposure: OK");
