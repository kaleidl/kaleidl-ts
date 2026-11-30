/**
 * LML loading: the textual MN 112 realization must land on the same
 * engine semantics as the YAML path. The golden expectation is the
 * same vector set the YAML profile passes (vectors/expected), so any
 * drift between the two loaders fails here, not downstream.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Engine, type Element } from "../src/index.js";
import { loadLmlFile } from "../src/node.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const VECTORS = path.join(ROOT, "vectors");

function build(node: any): Element {
  return {
    type: node.type,
    id: node.id,
    context: node.context,
    children: (node.children ?? []).map(build),
  };
}

function labelMap(profile: any, tree: Element): Record<string, any> {
  const labels = new Engine(profile).label(tree).labels;
  const out: Record<string, any> = {};
  for (const [id, label] of labels) out[id] = { assignment: label.value, reference: label.reference };
  return out;
}

function loadDocument(name: string): Element {
  return build(JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", name), "utf-8")).root);
}

function loadExpected(name: string): any {
  return JSON.parse(fs.readFileSync(path.join(VECTORS, "expected", name), "utf-8"));
}

test("the LML profile reproduces the golden YAML vector exactly", async () => {
  const profile = await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"));
  assert.deepStrictEqual(labelMap(profile, loadDocument("golden-tree.json")), loadExpected("golden-tree-labels.json"));
});

test("the LML profile reproduces the multi-annex YAML vector exactly", async () => {
  const profile = await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"));
  assert.deepStrictEqual(labelMap(profile, loadDocument("multi-annex-tree.json")), loadExpected("multi-annex-tree-labels.json"));
});

test("the LML profile reproduces the conditional-template vector exactly", async () => {
  const profile = await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"));
  assert.deepStrictEqual(labelMap(profile, loadDocument("directives-rules-tree.json")), loadExpected("directives-rules-tree-labels.json"));
});
