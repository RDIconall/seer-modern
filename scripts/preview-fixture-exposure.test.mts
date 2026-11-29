/**
 * The development mailbox fixtures are committed source. The preview route
 * calls notFound() in production, and that refusal does not rewrite the
 * fixtures. These assertions fail while a checkout of the fixtures still
 * carries client operational identifiers, and they pass once those fixtures
 * use synthetic names, study codes, order numbers, and example.com addresses.
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToString } from "react-dom/server";
import {
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError,
} from "next/dist/client/components/http-access-fallback/http-access-fallback.js";
import { sampleView } from "../src/app/dev/preview/sample.ts";
import { v3Preview } from "../src/app/dev/preview/v3-sample.ts";
import { ORG_DOMAIN } from "../src/lib/auth/org.ts";
import * as previewPage from "../src/app/dev/preview/page.tsx";

// page.tsx relies on Next's automatic JSX runtime
// (next/dist/build/swc/options.js sets react.runtime to "automatic").
// The test runner emits a classic JSX call, which resolves React globally.
globalThis.React = React;

function loadDevPreviewPage(): () => unknown {
  let exported: unknown = previewPage.default;
  while (
    exported &&
    typeof exported === "object" &&
    "default" in exported
  ) {
    exported = (exported as { default: unknown }).default;
  }
  if (typeof exported !== "function") {
    throw new Error("DevPreviewPage export was not callable");
  }
  assert.equal(exported.name, "DevPreviewPage");
  return exported as () => unknown;
}

const DevPreviewPage = loadDevPreviewPage();

const previewDir = path.join(process.cwd(), "src/app/dev/preview");

const clientMarkers = [
  "Abbott",
  "Advarra",
  "Akhila Kode",
  "Amy Staedtler",
  "Bizdevlabs",
  "Bond Trials",
  "CSUN",
  "CUHK",
  "Cepheid",
  "Dashlane",
  "Definitive Healthcare",
  "Everolimus",
  "GJ King",
  "Gabapentin",
  "Golden West",
  "Goodwin",
  "Habib Masso",
  "Jodi Lorenz",
  "Ju Dong Yang",
  "Laserfiche",
  "Liftric",
  "Lucianne Hill",
  "NanoMosaic",
  "Phillip Haarhoff",
  "RCD_2818",
  "RCD_2850",
  "RCD_2904",
  "RD006873",
  "RD007704",
  "Rachel's Dad",
  "Renae Pacha",
  "Rob Ribelin",
  "Robert Acorn",
  "Roche",
  "SCORR",
  "Sadanand Palekar",
  "Sandra Yasavul",
  "Sekisui",
  "Siemens",
  "Sravya Buddha",
  "Synology",
  "TGRP32",
  "TZC0426",
  "Thermo Fisher",
  "Tosoh",
  "Veritus",
  "Werfen",
  "Zaina Sen",
  "Zeke Misner",
];

function collectStrings(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out);
    return;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out);
  }
}

function previewSources(): Map<string, string> {
  const sources = new Map<string, string>();
  for (const name of readdirSync(previewDir)) {
    const full = path.join(previewDir, name);
    sources.set(name, readFileSync(full, "utf8"));
  }
  const exported: string[] = [];
  collectStrings(sampleView, exported);
  collectStrings(v3Preview, exported);
  sources.set("evaluated sampleView and v3Preview", exported.join("\n"));
  return sources;
}

function problemsIn(label: string, text: string): string[] {
  const found: string[] = [];
  const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  if (emails.some((email) => !/@example\.(com|org|net)$/i.test(email))) {
    found.push(`${label} contains a mailbox outside example.com`);
  }
  if (text.includes(ORG_DOMAIN)) {
    found.push(`${label} contains the organization mail domain`);
  }
  if (/\bP\d{6,}\b/.test(text)) {
    found.push(`${label} contains a purchase-order number`);
  }
  // Eight or more digits. A shorter run matches the mark's SVG fill.
  if (/#\d{8,}\b/.test(text)) {
    found.push(`${label} contains a contract number`);
  }
  for (const marker of clientMarkers) {
    if (text.includes(marker)) found.push(`${label} contains ${marker}`);
  }
  return found;
}

const previousNodeEnv = process.env.NODE_ENV;
const fixtureBytesBefore = new Map(
  [...previewSources().entries()]
    .filter(([label]) => label.endsWith(".ts") || label.endsWith(".tsx"))
    .map(([label, text]) => [label, text]),
);

process.env.NODE_ENV = "production";
let productionResult: unknown = "did-not-return";
let productionError: unknown;
try {
  productionResult = DevPreviewPage();
} catch (error) {
  productionError = error;
} finally {
  process.env.NODE_ENV = previousNodeEnv;
}

assert.equal(
  productionResult,
  "did-not-return",
  "production preview must refuse before it returns a page",
);
assert.equal(
  isHTTPAccessFallbackError(productionError),
  true,
  "production preview must refuse through Next notFound()",
);
assert.equal(
  getAccessFallbackHTTPStatus(productionError as { digest: string }),
  404,
  "production preview must answer 404",
);

const fixtureBytesAfter = new Map(
  [...previewSources().entries()]
    .filter(([label]) => label.endsWith(".ts") || label.endsWith(".tsx"))
    .map(([label, text]) => [label, text]),
);
assert.deepEqual(
  [...fixtureBytesAfter.entries()],
  [...fixtureBytesBefore.entries()],
  "the production refusal must not be what rewrites the committed fixtures",
);

process.env.NODE_ENV = "development";
let developmentHtml = "";
try {
  const developmentPage = DevPreviewPage();
  assert.notEqual(developmentPage, undefined);
  developmentHtml = renderToString(developmentPage as React.ReactElement);
} finally {
  process.env.NODE_ENV = previousNodeEnv;
}

const corpus = previewSources();
corpus.set("development preview HTML", developmentHtml);

const violations = [...corpus.entries()].flatMap(([label, text]) =>
  problemsIn(label, text),
);
assert.deepEqual(
  violations,
  [],
  "committed preview fixtures must be synthetic; the production 404 does not remove them from the checkout",
);

console.log("preview-fixture-exposure: OK");
