/**
 * Document lint (kaleidl/kaleidl-rs#136, kaleidl/kaleidl-ts#123): the
 * profile-free checks over a content tree — missing and duplicate
 * element ids, self targets and dangling targets — in depth-first
 * pre-order, with the per-element rule order and exact messages of the
 * core.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Element, lintDocument } from "../src/index.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function loadTree(name: string): Element {
  const data = JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", name), "utf-8"));
  const build = (node: any): Element =>
    new Element({
      type: node.type,
      id: node.id,
      context: node.context,
      number: node.number,
      target: node.target,
      children: (node.children ?? []).map(build),
    });
  return build(data.root);
}

test("the golden tree lints clean", () => {
  assert.deepStrictEqual(lintDocument(loadTree("golden-tree.json")), []);
});

test("every rule fires in depth-first pre-order with the fixed rule order", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    children: [
      new Element({ type: "clause", id: "" }),
      new Element({ type: "clause", id: "a", target: "a" }),
      new Element({ type: "clause", id: "b", target: "nowhere" }),
      new Element({ type: "clause", id: "a" }),
      new Element({ type: "clause", id: "a", target: "a" }),
      new Element({ type: "clause", id: "c", target: "doc" }),
      new Element({ type: "clause", target: "nowhere" }),
      new Element({ type: "clause", id: "d", target: "a" }),
      new Element({ type: "clause", id: "e", target: "e" }),
    ],
  });
  assert.deepStrictEqual(lintDocument(tree), [
    {
      code: "missing_element_id",
      severity: "warning",
      element: null,
      message: "Element of type 'clause' has no id.",
    },
    {
      code: "self_target",
      severity: "error",
      element: "a",
      message: "Element 'a' targets itself.",
    },
    {
      code: "dangling_target",
      severity: "error",
      element: "b",
      message: "Element 'b' targets unknown element id 'nowhere'.",
    },
    {
      code: "duplicate_element_id",
      severity: "error",
      element: "a",
      message: "Element id 'a' is used by more than one element.",
    },
    {
      code: "duplicate_element_id",
      severity: "error",
      element: "a",
      message: "Element id 'a' is used by more than one element.",
    },
    {
      code: "self_target",
      severity: "error",
      element: "a",
      message: "Element 'a' targets itself.",
    },
    {
      code: "missing_element_id",
      severity: "warning",
      element: null,
      message: "Element of type 'clause' has no id.",
    },
    {
      code: "dangling_target",
      severity: "error",
      element: null,
      message: "Element without id targets unknown element id 'nowhere'.",
    },
    {
      code: "self_target",
      severity: "error",
      element: "e",
      message: "Element 'e' targets itself.",
    },
  ]);
});

test("a target resolving to an element later in the tree is not dangling", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    children: [
      new Element({ type: "clause", id: "c1", target: "c2" }),
      new Element({
        type: "clause",
        id: "c2",
        children: [new Element({ type: "note", id: "n1" })],
      }),
    ],
  });
  assert.deepStrictEqual(lintDocument(tree), []);
});

test("the walk is depth-first pre-order: a subtree's findings precede its siblings'", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    children: [
      new Element({
        type: "clause",
        id: "c1",
        children: [
          new Element({ type: "note", target: "gone" }),
          new Element({ type: "note", id: "n1" }),
        ],
      }),
      new Element({ type: "figure", id: "fig" }),
      new Element({ type: "figure", id: "fig" }),
    ],
  });
  assert.deepStrictEqual(lintDocument(tree), [
    {
      code: "missing_element_id",
      severity: "warning",
      element: null,
      message: "Element of type 'note' has no id.",
    },
    {
      code: "dangling_target",
      severity: "error",
      element: null,
      message: "Element without id targets unknown element id 'gone'.",
    },
    {
      code: "duplicate_element_id",
      severity: "error",
      element: "fig",
      message: "Element id 'fig' is used by more than one element.",
    },
  ]);
});

test("a tree with no ids reports the root and every child as missing", () => {
  const tree = new Element({
    type: "document",
    children: [new Element({ type: "clause" })],
  });
  assert.deepStrictEqual(lintDocument(tree), [
    {
      code: "missing_element_id",
      severity: "warning",
      element: null,
      message: "Element of type 'document' has no id.",
    },
    {
      code: "missing_element_id",
      severity: "warning",
      element: null,
      message: "Element of type 'clause' has no id.",
    },
  ]);
});

test("finding objects carry exactly code, severity, element and message", () => {
  const tree = new Element({ type: "document", id: "d", target: "x" });
  const findings = lintDocument(tree);
  assert.strictEqual(findings.length, 1);
  assert.deepStrictEqual(Object.keys(findings[0]), ["code", "severity", "element", "message"]);
  assert.strictEqual(findings[0].element, "d");
});
