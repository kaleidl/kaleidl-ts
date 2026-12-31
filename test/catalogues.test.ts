/**
 * The built-in profile catalogues (kaleidl/kaleidl-ts#144,
 * kaleidl/kaleidl-testsuite#121, kaleidl/kaleidl-testsuite#133): the
 * convention library (`conventions()` / `convention(id)`,
 * `kaleidl-conventions/1`) and the Metanorma flavor corpus (`flavors()` /
 * `flavor(id)`, `kaleidl-flavors/1`) exported from the library entry —
 * counts, order, verbatim embedding, schema tags, lookup misses and
 * immutability.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  CONVENTIONS_SCHEMA,
  FLAVORS_SCHEMA,
  convention,
  conventions,
  flavor,
  flavors,
  type Convention,
  type Flavor,
} from "../src/index.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const CONVENTIONS_FILE = path.join(ROOT, "data", "conventions.json");
const FLAVORS_FILE = path.join(ROOT, "data", "flavors.json");

const CONVENTION_IDS = [
  "ietf-rfc",
  "ieee-sa",
  "legal",
  "patents",
  "academic",
  "book",
  "markdown-docs",
];

const FLAVOR_IDS = [
  "bipm", "bsh", "bsi", "cc", "cie", "csa", "dsa", "elf", "enosema",
  "evs", "gb", "generic", "iala", "iala-guideline", "iala-standard",
  "icc", "iec", "ieee", "ietf", "iho", "iso", "itu", "jcgm", "jis",
  "m3aawg", "mbxif", "nist", "ogc", "oiml", "oiml-cs", "pdfa",
  "plateau", "ribose", "swf", "un", "wmo",
];

interface RawRecord {
  id: string;
  title: string;
  description: string;
  lml: string;
  yaml: string;
}

function packagedConventions(): { schema: string; conventions: RawRecord[] } {
  return JSON.parse(fs.readFileSync(CONVENTIONS_FILE, "utf-8"));
}

function packagedFlavors(): { schema: string; flavors: RawRecord[] } {
  return JSON.parse(fs.readFileSync(FLAVORS_FILE, "utf-8"));
}

test("the convention catalogue carries the seven conventions in catalogue order", () => {
  const catalogue = packagedConventions();
  assert.equal(CONVENTIONS_SCHEMA, "kaleidl-conventions/1");
  assert.equal(catalogue.schema, CONVENTIONS_SCHEMA);
  assert.deepEqual(catalogue.conventions.map((entry) => entry.id), CONVENTION_IDS);
  assert.deepEqual(conventions().map((entry) => entry.id), CONVENTION_IDS);
  assert.equal(conventions().length, 7);
});

test("conventions() embeds each entry verbatim as a frozen record", () => {
  for (const raw of packagedConventions().conventions) {
    const entry = convention(raw.id);
    assert.ok(entry, `convention(${raw.id}) resolves`);
    assert.equal(entry.id, raw.id);
    assert.equal(entry.title, raw.title);
    assert.equal(entry.description, raw.description);
    assert.equal(entry.lml, raw.lml);
    assert.equal(entry.yaml, raw.yaml);
    assert.deepEqual(Object.keys(entry), [
      "id",
      "title",
      "description",
      "lml",
      "yaml",
    ]);
    assert.ok(Object.isFrozen(entry), `${raw.id} record is frozen`);
    assert.ok(entry.lml.length > 0 && entry.yaml.length > 0);
  }
  assert.ok(Object.isFrozen(conventions()), "the conventions array is frozen");
  for (const entry of conventions()) {
    assert.ok(Object.isFrozen(entry), `${entry.id} in conventions() is frozen`);
  }
});

test("conventions() is stable across calls and a lookup miss is undefined", () => {
  const first: readonly Convention[] = conventions();
  assert.equal(conventions(), first, "the same frozen catalogue array is returned");
  assert.deepEqual(
    conventions().map((entry) => entry.id),
    CONVENTION_IDS,
  );
  assert.equal(convention("no-such-convention"), undefined);
});

test("the flavor catalogue carries the thirty-six flavors in stable id order", () => {
  const catalogue = packagedFlavors();
  assert.equal(FLAVORS_SCHEMA, "kaleidl-flavors/1");
  assert.equal(catalogue.schema, FLAVORS_SCHEMA);
  assert.deepEqual(catalogue.flavors.map((entry) => entry.id), FLAVOR_IDS);
  assert.deepEqual(flavors().map((entry) => entry.id), FLAVOR_IDS);
  assert.equal(flavors().length, 36);
  assert.deepEqual(
    flavors().map((entry) => entry.id),
    flavors().map((entry) => entry.id).slice().sort(),
    "the flavor ids are in stable id order",
  );
});

test("flavors() embeds each entry verbatim as a frozen five-field record", () => {
  for (const raw of packagedFlavors().flavors) {
    const entry = flavor(raw.id);
    assert.ok(entry, `flavor(${raw.id}) resolves`);
    assert.equal(entry.id, raw.id);
    assert.equal(entry.title, raw.title);
    assert.equal(entry.description, raw.description);
    assert.equal(entry.lml, raw.lml);
    assert.equal(entry.yaml, raw.yaml);
    assert.deepEqual(Object.keys(entry), [
      "id",
      "title",
      "description",
      "lml",
      "yaml",
    ]);
    assert.ok(Object.isFrozen(entry), `${raw.id} record is frozen`);
    assert.ok(entry.lml.length > 0 && entry.yaml.length > 0);
  }
  assert.ok(Object.isFrozen(flavors()), "the flavors array is frozen");
  for (const entry of flavors()) {
    assert.ok(Object.isFrozen(entry), `${entry.id} in flavors() is frozen`);
  }
});

test("flavors() is stable across calls and a lookup miss is undefined", () => {
  const first: readonly Flavor[] = flavors();
  assert.equal(flavors(), first, "the same frozen catalogue array is returned");
  assert.deepEqual(
    flavors().map((entry) => entry.id),
    FLAVOR_IDS,
  );
  assert.equal(flavor("no-such-flavor"), undefined);
});

test("the embedded catalogues cannot be mutated through the accessors", () => {
  assert.throws(() => {
    (conventions() as Convention[]).push(conventions()[0]);
  }, TypeError);
  assert.throws(() => {
    (conventions()[0] as { id: string }).id = "changed";
  }, TypeError);
  assert.throws(() => {
    (flavors() as Flavor[]).length = 0;
  }, TypeError);
  assert.throws(() => {
    (flavors()[0] as { lml: string }).lml = "changed";
  }, TypeError);
  assert.equal(conventions()[0].id, "ietf-rfc");
  assert.equal(flavors()[0].id, "bipm");
  assert.equal(conventions().length, 7);
  assert.equal(flavors().length, 36);
});
