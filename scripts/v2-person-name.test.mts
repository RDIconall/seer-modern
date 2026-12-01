/**
 * Gate: show people as people.
 *
 * Triage listed raw addresses — "billing@definitivehc.com" tells you nothing
 * about who is asking. Names now come from the user's contacts, and Exchange
 * hands most corporate ones back as a directory sort key ("Marlow, Tessa"),
 * which is not how anyone refers to a colleague.
 *
 * The flip must be conservative: credentials and generational suffixes are not
 * given names, and mangling someone's name is worse than leaving it alone.
 */
import assert from "node:assert/strict";
import { personName } from "../src/lib/v2/view/person-name.ts";

// THE CASE: a directory sort key becomes a name.
assert.equal(personName("Marlow, Tessa"), "Tessa Marlow");
assert.equal(personName("Ferreira Lago, Ines"), "Ines Ferreira Lago");
assert.equal(personName("Vardakis, John A"), "John A Vardakis");
assert.equal(personName("Lin, Grace D."), "Grace D. Lin");
assert.equal(personName("Park, Owen  L"), "Owen  L Park");

// Credentials are not first names — these must be left exactly as they are.
assert.equal(personName("Elias Brennecke, M.D."), "Elias Brennecke, M.D.");
assert.equal(personName("Nikhil Rao, MD"), "Nikhil Rao, MD");
assert.equal(personName("John Smith, Jr."), "John Smith, Jr.");
assert.equal(personName("Jane Doe, PhD"), "Jane Doe, PhD");
assert.equal(personName("Ann Lee, CPA"), "Ann Lee, CPA");

// Names with no comma pass through untouched.
assert.equal(personName("Robin Ashby"), "Robin Ashby");
assert.equal(personName("dennis vollmer"), "dennis vollmer");
assert.equal(personName("Liesel Straßburger"), "Liesel Straßburger");

// More than one comma is not a two-part name; leave it alone rather than guess.
assert.equal(
  personName("Rao, Nikhil, MD, MBA via LinkedIn"),
  "Rao, Nikhil, MD, MBA via LinkedIn",
);

// Company and system senders are untouched.
assert.equal(personName("LinkedIn News"), "LinkedIn News");
assert.equal(personName("TechnologyPark -  LaboratoryforSale.com"), "TechnologyPark -  LaboratoryforSale.com");

// An address is never rearranged, even if it somehow contains a comma.
assert.equal(personName("a,b@example.com"), "a,b@example.com");

// Empty and missing values are safe.
assert.equal(personName(""), "");
assert.equal(personName(null), "");
assert.equal(personName(undefined), "");
assert.equal(personName("  Marlow, Tessa  "), "Tessa Marlow");

// A dangling comma is not a name to flip.
assert.equal(personName("Marlow,"), "Marlow,");
assert.equal(personName(", Tessa"), ", Tessa");

console.log("v2-person-name: ok");
