/**
 * The compiled-profile form in the pure engine (kaleidl/kaleidl-rs#86,
 * kaleidl/kaleidl-rs#92): `profileToCompiled` writes the cache envelope the
 * Rust core writes, `loadProfileCompiled` restores the identical Profile
 * and refuses what the loaders refuse.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  COMPILED_PROFILE_SCHEMA,
  Engine,
  ParseError,
  ResolutionError,
  Element,
  loadProfile,
  loadProfileCompiled,
  profileToCompiled,
} from "../src/index.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function profileTexts(): [string, string][] {
  const dir = path.join(VECTORS, "profiles");
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".yaml"))
    .sort()
    .map((name) => [name, fs.readFileSync(path.join(dir, name), "utf-8")]);
}

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    number: node.number,
    children: (node.children ?? []).map(build),
  });
}

test("every vector profile round-trips through the compiled bytes", () => {
  const pairs = profileTexts();
  assert.ok(pairs.length >= 10);
  for (const [name, text] of pairs) {
    const profile = loadProfile(text);
    const compiled = profileToCompiled(profile);
    assert.ok(compiled.includes(COMPILED_PROFILE_SCHEMA), name);
    assert.deepEqual(loadProfileCompiled(compiled), profile, `${name}: restored`);
    assert.equal(profileToCompiled(loadProfileCompiled(compiled)), compiled, `${name}: stable`);
  }
});

test("a compiled profile labels the golden tree exactly", () => {
  const profile = loadProfile(
    fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8"),
  );
  const compiled = loadProfileCompiled(profileToCompiled(profile));
  const tree = build(
    JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", "golden-tree.json"), "utf-8")).root,
  );
  const expected = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "expected", "golden-tree-labels.json"), "utf-8"),
  );
  const result = new Engine(compiled).label(tree).result;
  const got: Record<string, any> = {};
  for (const [id, label] of Object.entries(result.labelsByElementId())) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepEqual(got, expected);
});

test("a foreign schema tag is refused", () => {
  const compiled = JSON.parse(profileToCompiled(loadProfile(profileTexts()[0][1])));
  compiled.schema = "kaleidl-profile-compiled/2";
  assert.throws(() => loadProfileCompiled(JSON.stringify(compiled)), /unsupported compiled profile schema/);
  assert.throws(() => loadProfileCompiled("{}"), /unsupported compiled profile schema/);
});

test("bytes that are not a compiled profile are refused", () => {
  for (const source of ["not json", "", "[1,2]"]) {
    assert.throws(() => loadProfileCompiled(source), ParseError, JSON.stringify(source));
  }
});

test("the loaders' validation applies to a hand-edited cache", () => {
  const compiled = JSON.parse(profileToCompiled(loadProfile(profileTexts()[0][1])));
  const labeller = compiled.instances.find((instance: any) => instance.type === "Labeller");
  labeller.properties.sequence = { ref: "NoSuchSequence" };
  assert.throws(() => loadProfileCompiled(JSON.stringify(compiled)), ResolutionError);
  const duplicate = JSON.parse(profileToCompiled(loadProfile(profileTexts()[0][1])));
  duplicate.instances.push({ ...duplicate.instances[0] });
  assert.throws(() => loadProfileCompiled(JSON.stringify(duplicate)), /duplicate instance name/);
});
