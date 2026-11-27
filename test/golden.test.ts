import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Engine, loadProfile, Element } from "../src/index.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function build(node: any): Element {
  return {
    type: node.type,
    id: node.id,
    context: node.context,
    children: (node.children ?? []).map(build),
  };
}

const profile = loadProfile(
  fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8"),
);
const tree = build(
  JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", "golden-tree.json"), "utf-8")).root,
);
const expected = JSON.parse(
  fs.readFileSync(path.join(VECTORS, "expected", "golden-tree-labels.json"), "utf-8"),
);

test("golden tree labels match the reference vectors", () => {
  const labels = new Engine(profile).label(tree).labels;
  const got: Record<string, any> = {};
  for (const [id, label] of labels) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepStrictEqual(got, expected);
});

test("ISO reference rule: term word on first-level references only", () => {
  const labels = new Engine(profile).label(tree).labels;
  assert.strictEqual(labels.get("scope")?.reference, "Clause 1");
  assert.strictEqual(labels.get("general")?.reference, "1.1");
  assert.strictEqual(labels.get("annex_a_intro")?.reference, "Clause A.1");
});
