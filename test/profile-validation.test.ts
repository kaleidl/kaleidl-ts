/**
 * MN 112 "Validation": a conforming processor rejects a realization
 * with invalid syntax, YAML aliases/custom tags/repeated mapping keys,
 * a wrong schema or missing keys, duplicate instance names,
 * malformed `{ref:}` mappings, or references resolving to nothing.
 *
 * Mirror of the core's tests/profile_validation.rs and the pure-Ruby
 * gem's yaml_realization_spec.rb validation cases.
 */
import { test } from "node:test";
import assert from "node:assert";
import { loadProfile, ParseError, ResolutionError } from "../src/index.js";
import { loadLml } from "../src/node.js";

const HEADER = "schema: mn112/1\ninstances:\n";
const yaml = (body: string) => `${HEADER}${body}`;

test("rejects wrong schema and missing or extra keys", () => {
  assert.throws(() => loadProfile("schema: mn112/2\ninstances: []\n"), ParseError);
  assert.throws(() => loadProfile("instances: []\n"), ParseError);
  assert.throws(
    () => loadProfile(yaml("- name: A\n  type: LabelStyle\n  extra: 1\n  properties: {}\n")),
    ParseError,
  );
  assert.throws(() => loadProfile(yaml("- name: A\n  type: LabelStyle\n")), ParseError);
});

test("rejects unknown models and duplicate instance names", () => {
  assert.throws(
    () => loadProfile(yaml("- name: A\n  type: NotAModel\n  properties: {}\n")),
    ParseError,
  );
  const duplicate = yaml(
    "- name: A\n  type: LabelStyle\n  properties: {}\n" +
      "- name: A\n  type: LabelContext\n  properties: {}\n",
  );
  assert.throws(() => loadProfile(duplicate), ParseError);
});

test("rejects malformed and unresolved references", () => {
  assert.throws(
    () =>
      loadProfile(
        yaml("- name: A\n  type: LabelStyle\n  properties: {x: {ref: B, extra: 1}}\n"),
      ),
    ParseError,
  );
  assert.throws(
    () =>
      loadProfile(
        yaml("- name: A\n  type: LabelStyle\n  properties: {x: {ref: 3}}\n"),
      ),
    ParseError,
  );
  assert.throws(
    () =>
      loadProfile(
        yaml("- name: A\n  type: LabelStyle\n  properties: {labellers: [{ref: Nowhere}]}\n"),
      ),
    ResolutionError,
  );
  const profile = loadProfile(
    yaml(
      "- name: A\n  type: Labeller\n  properties: {sequence: {ref: DecimalNumericSequence}}\n" +
        "- name: S\n  type: LabelStyle\n  properties: {}\n",
    ),
  );
  assert.deepStrictEqual(profile.instances.A.properties.sequence, {
    ref: "DecimalNumericSequence",
  });
});

test("rejects YAML aliases, custom tags and repeated mapping keys", () => {
  assert.throws(
    () =>
      loadProfile(
        yaml(
          "- name: A\n  type: LabelStyle\n  properties: &a {}\n" +
            "- name: B\n  type: LabelContext\n  properties: *a\n",
        ),
      ),
    ParseError,
  );
  assert.doesNotThrow(() =>
    loadProfile(
      "schema: mn112/1\ninstances:\n- name: A\n  type: LabelStyle\n  properties: &a {}\n",
    ),
  );
  assert.throws(
    () =>
      loadProfile(
        yaml("- name: A\n  type: LabelStyle\n  properties: {x: !foo bar}\n"),
      ),
    ParseError,
  );
  assert.throws(
    () =>
      loadProfile(
        yaml("- name: A\n  type: LabelStyle\n  properties: {}\n  properties: {}\n"),
      ),
    ParseError,
  );
});

test("an alias-like string inside quotes is plain text", () => {
  const profile = loadProfile(
    yaml("- name: A\n  type: LabelStyle\n  properties:\n    definition: \"see *foo and # bar\"\n"),
  );
  assert.strictEqual(profile.instances.A.properties.definition, "see *foo and # bar");
});

test("LML enforces the same validation rules", async () => {
  await assert.rejects(
    loadLml(
      'instance S < LabelStyle { name = "S" }\ninstance S < LabelStyle { name = "T" }\n',
    ),
    ParseError,
  );
  await assert.rejects(loadLml('instance X < NotANamedModel { name = "X" }\n'), ParseError);
  await assert.rejects(
    loadLml(
      'instance S < LabelStyle { name = "S" }\n' +
        'instance L < Labeller { id = "l" context = MissingContext type = "clause" }\n',
    ),
    ResolutionError,
  );
  const valid = await loadLml(
    'instance S < LabelStyle { name = "S" }\n' +
      'instance L < Labeller { id = "l" sequence = ref:(DecimalNumericSequence) }\n',
  );
  assert.strictEqual(valid.instances.L.properties.sequence.ref, "DecimalNumericSequence");
});
