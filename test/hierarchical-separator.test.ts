/**
 * The labeller's `hierarchical_separator` and the `%h` placeholder
 * (MN 112 "Hierarchical paths"): a lettered part whose subclauses join
 * with a space and then chain with dots — "A", "A 1", "A 1.1"
 * (kaleidl-ruby#28, the mixed ancestor join).
 *
 * Mirror of the core's tests/hierarchical_separator.rs.
 */
import { test } from "node:test";
import assert from "node:assert";
import { Engine, Element, loadProfile } from "../src/index.js";

const PROFILE = `
schema: mn112/1
instances:
- name: PartStyle
  type: LabelStyle
  properties:
    name: Lettered parts with a spaced clause chain
    definition: A lettered-part scheme whose clause chain follows a space.
    labellers:
    - id:part_labeller
    - id:clause_labeller
    contexts:
    - ref: DocumentContext
    templates:
    - ref: PartTemplate
    - ref: ClauseTemplate
- name: DocumentContext
  type: LabelContext
  properties:
    name: document
- name: PartTemplate
  type: LabelTemplate
  properties:
    pattern: "%n"
- name: ClauseTemplate
  type: LabelTemplate
  properties:
    pattern: "%h"
- name: PartLabeller
  type: Labeller
  properties:
    id: part_labeller
    sequence:
      ref: AlphaUpperNumericSequence
    context:
      ref: DocumentContext
    type: part
    template:
    - ref: PartTemplate
    hierarchical_separator: " "
- name: ClauseLabeller
  type: Labeller
  properties:
    id: clause_labeller
    sequence:
      ref: DecimalNumericSequence
    context:
      ref: DocumentContext
    parent:
      ref: PartLabeller
    type: clause
    template:
    - ref: ClauseTemplate
`;

function node(type: string, id: string, children: Element[] = []): Element {
  return new Element({ type, id, children });
}

function run(profileText: string): Map<string, { value: string; hierarchical: string | null }> {
  const root = node("document", "doc", [
    node("part", "part_a", [
      node("clause", "a1", [node("clause", "a1a"), node("clause", "a1b")]),
      node("clause", "a2"),
    ]),
    node("part", "part_b", [node("clause", "b1")]),
  ]);
  root.context = "DocumentContext";
  const labels = new Engine(loadProfile(profileText)).label(root).result.labelsByElementId();
  return new Map(Object.entries(labels).map(([id, label]) => [
    id,
    { value: label.value, hierarchical: label.hierarchical ?? null },
  ]));
}

test("a lettered part joins its clause chain with a space then dots", () => {
  const labels = run(PROFILE);
  const values = Object.fromEntries([...labels].map(([id, l]) => [id, l.value]));
  assert.deepStrictEqual(values, {
    part_a: "A",
    a1: "A 1",
    a1a: "A 1.1",
    a1b: "A 1.2",
    a2: "A 2",
    part_b: "B",
    b1: "B 1",
  });
  assert.strictEqual(labels.get("a1a")?.hierarchical, "A 1.1");
});

test("the separator defaults to a full stop", () => {
  const labels = run(PROFILE.replace('hierarchical_separator: " "', ""));
  assert.strictEqual(labels.get("a1")?.value, "A.1");
  assert.strictEqual(labels.get("a1a")?.value, "A.1.1");
});
