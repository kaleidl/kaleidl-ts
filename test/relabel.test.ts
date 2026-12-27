/**
 * Incremental relabel (kaleidl/kaleidl-rs#91): `Engine#relabel(path,
 * subtree)` equals a full `Engine#label` of the edited tree — the
 * labels keyed by element id, the document-order result and the
 * manifest — for every subtree of the vector documents (the same
 * vector list the core's tests/relabel.rs runs).
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Engine, Element, loadProfile } from "../src/index.js";
import "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

const SETS: [string, string][] = [
  ["iso_iec_label_style.yaml", "golden-tree.json"],
  ["iso_iec_label_style.yaml", "multi-annex-tree.json"],
  ["iso_iec_label_style.yaml", "list-levels-tree.json"],
  ["iso_iec_label_style.yaml", "directives-rules-tree.json"],
  ["iso_iec_label_style.yaml", "explicit-number-tree.json"],
  ["parent_separator_label_style.yaml", "parent-separator-tree.json"],
  ["mn112a-label-style.yaml", "mn112a-tree.json"],
  ["mn112-sequences.yaml", "sequences-tree.json"],
  ["sequence_zoo_label_style.yaml", "zoo-tree.json"],
  ["gb_2020_label_style.yaml", "gb-tree.json"],
  ["gb_2020_label_style.yaml", "gb-terms-tree.json"],
  ["jis_2019_label_style.yaml", "jis-tree.json"],
  ["chinese_ledger_financial_label_style.yaml", "ledger-financial-tree.json"],
  ["numerals_2_label_style.yaml", "numerals-2-tree.json"],
  ["mixed_join_label_style.yaml", "mixed-join-tree.json"],
];

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    number: node.number,
    children: (node.children ?? []).map(build),
  });
}

function allPaths(node: any, prefix: number[] = [], out: number[][] = []): number[][] {
  out.push(prefix);
  (node.children ?? []).forEach((child: any, index: number) =>
    allPaths(child, [...prefix, index], out),
  );
  return out;
}

function at(root: any, path: number[]): any {
  let node = root;
  for (const index of path) node = node.children[index];
  return node;
}

function replaceAt(root: any, path: number[], replacement: any): any {
  const copy = structuredClone(root);
  if (path.length === 0) return structuredClone(replacement);
  let parent = copy;
  for (const index of path.slice(0, -1)) parent = parent.children[index];
  parent.children[path[path.length - 1]] = structuredClone(replacement);
  return copy;
}

// The three edits a subtree gets: a child appended (a counter moves),
// the last child removed, and the subtree replaced unchanged.
function mutate(node: any, kind: number): any {
  const copy = structuredClone(node);
  if (kind === 0) {
    const template =
      (copy.children ?? [])[0] ?? {
        type: "clause",
        id: "new-clause",
        context: "ClauseContext",
        children: [],
      };
    const added = structuredClone(template);
    added.id = `${template.id ?? "node"}--added`;
    added.children = [];
    copy.children = [...(copy.children ?? []), added];
  } else if (kind === 1) {
    (copy.children ?? []).pop();
  }
  return copy;
}

function assertSame(got: Engine, want: Engine, context: string): void {
  assert.deepStrictEqual(
    [...got.result].map((label) => ({ ...label })),
    [...want.result].map((label) => ({ ...label })),
    `result entries differ: ${context}`,
  );
  assert.deepStrictEqual(
    Object.fromEntries(got.labels),
    Object.fromEntries(want.labels),
    `labels differ: ${context}`,
  );
  assert.deepStrictEqual(got.result.manifest(), want.result.manifest(), `manifest differs: ${context}`);
}

for (const [profileName, documentName] of SETS) {
  test(`relabel equals label for every subtree of ${documentName}`, () => {
    const profile = loadProfile(
      fs.readFileSync(path.join(VECTORS, "profiles", profileName), "utf-8"),
    );
    const root = JSON.parse(
      fs.readFileSync(path.join(VECTORS, "documents", documentName), "utf-8"),
    ).root;
    const tree = build(root);
    for (const path_ of allPaths(root)) {
      for (let kind = 0; kind < 3; kind++) {
        const replaced = mutate(at(root, path_), kind);
        const edited = replaceAt(root, path_, replaced);
        const want = new Engine(profile).label(build(edited));
        const incremental = new Engine(profile).label(tree);
        assert.strictEqual(incremental.relabel(path_, build(replaced)), incremental);
        const context = `${documentName} path ${JSON.stringify(path_)} kind ${kind}`;
        assertSame(incremental, want, context);
        if (kind !== 2) {
          const replacedTwice = mutate(at(edited, path_), (kind + 1) % 2);
          const editedTwice = replaceAt(edited, path_, replacedTwice);
          const wantTwice = new Engine(profile).label(build(editedTwice));
          incremental.relabel(path_, build(replacedTwice));
          assertSame(incremental, wantTwice, `${context} (chained)`);
        }
      }
    }
  });
}

test("relabel requires a prior label", () => {
  const profile = loadProfile(
    fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8"),
  );
  const root = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "documents", "golden-tree.json"), "utf-8"),
  ).root;
  const engine = new Engine(profile);
  assert.throws(() => engine.relabel([0], build(root)), /relabel requires a completed label/);
});

test("relabel refuses a path the tree does not have", () => {
  const profile = loadProfile(
    fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8"),
  );
  const root = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "documents", "golden-tree.json"), "utf-8"),
  ).root;
  const engine = new Engine(profile).label(build(root));
  assert.throws(() => engine.relabel([99], build(root)), /not in the labeled tree/);
});
