/**
 * An element's explicit `number` (an author's `number="3bis"` or
 * `number="0"`): the engine uses it verbatim as the element's
 * sequence value and as `%n` in templates, and chains it into the
 * descendants' hierarchical labels; an all-digit number moves the
 * element's counter (so the next sibling follows on from it), any
 * other leaves it alone, and the element still counts toward the
 * element_count_* template conditions while taking no sequence
 * position of its own.
 *
 * Mirror of the core's tests/explicit_number.rs over the same ISO/IEC
 * profile vector.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  Element,
  Engine,
  loadProfile,
  type Label,
  type Profile,
} from "../src/index.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function isoProfile(): Profile {
  return loadProfile(
    fs.readFileSync(
      path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"),
      "utf-8",
    ),
  );
}

// Trees are built through the real builder API (ContentElement in the
// gem): addChild over constructed Elements, like the core oracle's
// node/clause helpers.
function node(
  etype: string,
  id: string,
  context?: string | null,
  number?: string | null,
): Element {
  return new Element({
    type: etype,
    id,
    context: context ?? null,
    number: number ?? null,
  });
}

function clause(id: string, number?: string | null): Element {
  return node("clause", id, "ClauseContext", number);
}

function run(tree: Element): Record<string, Label> {
  const engine = new Engine(isoProfile()).label(tree);
  return engine.result.labelsByElementId();
}

test("an explicit number replaces the value and digits move the counter", () => {
  const bis = clause("c3bis", "3bis");
  bis.addChild(node("subclause", "c3bis_1", "ClauseContext"));
  const root = node("document", "doc", "DocumentContext");
  root.addChild(clause("c0", "0"));
  root.addChild(clause("c1"));
  root.addChild(clause("c2"));
  root.addChild(clause("c3"));
  root.addChild(bis);
  root.addChild(clause("c4"));
  root.addChild(clause("c10", "10"));
  root.addChild(clause("c11"));

  const labels = run(root);
  const value = (id: string) => labels[id].sequenceValue;

  // The explicit numbers render verbatim; the plain siblings continue
  // on from an all-digit predecessor ("0" → 1, "10" → 11) and from
  // the last counted position past a non-digit one ("3bis" → 4).
  assert.deepStrictEqual(
    ["c0", "c1", "c2", "c3", "c3bis", "c4", "c10", "c11"].map(value),
    ["0", "1", "2", "3", "3bis", "4", "10", "11"],
  );
  // The explicit path chains into the descendants' hierarchical
  // labels, rendered forms included (3bis / 3bis.1).
  assert.strictEqual(labels.c3bis.hierarchical, "3bis");
  assert.strictEqual(labels.c3bis_1.hierarchical, "3bis.1");
  assert.strictEqual(labels.c3bis.value, "3bis");
  assert.strictEqual(labels.c3bis.reference, "Clause 3bis");
  assert.strictEqual(labels.c3bis_1.value, "3bis.1");
  assert.strictEqual(labels.c3bis_1.reference, "3bis.1");
  // An explicit-numbered element takes no sequence position.
  assert.strictEqual(labels.c3bis.position, undefined);
  assert.strictEqual(labels.c0.position, undefined);
  assert.strictEqual(labels.c10.position, undefined);
  // The plain siblings keep theirs.
  assert.strictEqual(labels.c4.position, 4);
  assert.strictEqual(labels.c11.position, 11);
});

test("an explicit number still counts toward element_count conditions", () => {
  const root = node("document", "doc", "DocumentContext");
  const c = root.addChild(clause("c"));
  c.addChild(node("note", "n0", null, "0"));
  c.addChild(node("note", "n1"));

  const labels = run(root);
  // The explicit note took no position yet counted toward the note
  // count, so the plural (element_count_gt 1) template fired for both;
  // its all-digit "0" moved the counter, so the next note is NOTE 1.
  assert.strictEqual(labels.n0.value, "NOTE 0");
  assert.strictEqual(labels.n0.reference, "Clause 1, NOTE 0");
  assert.strictEqual(labels.n1.value, "NOTE 1");
  assert.strictEqual(labels.n0.position, undefined);
  assert.strictEqual(labels.n1.position, 1);
});

test("elements without a number label exactly as before", () => {
  const root = node("document", "doc", "DocumentContext");
  const a = root.addChild(clause("a"));
  a.addChild(node("subclause", "a1", "ClauseContext"));
  root.addChild(clause("b"));

  const labels = run(root);
  assert.deepStrictEqual(
    ["a", "a1", "b"].map((id) => [labels[id].value, labels[id].position]),
    [["1", 1], ["1.1", 1], ["2", 2]],
  );
  assert.strictEqual(labels.a.reference, "Clause 1");
  assert.strictEqual(labels.a1.hierarchical, "1.1");
});

test("an empty explicit number counts but leaves the counter alone", () => {
  const root = node("document", "doc", "DocumentContext");
  root.addChild(clause("c0", ""));
  root.addChild(clause("c1"));
  root.addChild(clause("c2"));

  const labels = run(root);
  // The empty number is an explicit number (it counts toward the
  // conditions) but is no sequence of digits: the counter stays where
  // it was, and the next plain sibling continues it.
  assert.strictEqual(labels.c0.sequenceValue, "");
  assert.strictEqual(labels.c0.position, undefined);
  assert.strictEqual(labels.c1.value, "1");
  assert.strictEqual(labels.c2.value, "2");
});
