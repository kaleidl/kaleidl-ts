/**
 * Cross-references (kaleidl/kaleidl-rs#103): a collection is one
 * content tree, and any element may name a `target` — the id of
 * another element of the same tree — whose label its template renders
 * through the `%target` placeholders (`%target`, `%target_assignment`,
 * `%target_h`, `%target_parent`). The placeholders resolve after the
 * whole walk has labeled every element: forward references and
 * references across a collection's parts work the same way. Mirrors
 * the core's tests/collection_refs.rs.
 */
import { test } from "node:test";
import assert from "node:assert";
import { Element, Engine, type Label } from "../src/index.js";
import { loadLml } from "../src/node.js";

const COLLECTION_PROFILE = `
LabelContext "CollectionContext" {
  name = "collection"
}

LabelContext "PartContext" {
  name = "part"
  parent = ref:(CollectionContext)
}

LabelTemplate "PartLabelTemplate" {
  pattern = "Part %n"
}

Labeller "PartLabeller" {
  id = "part_labeller"
  sequence = ref:(DecimalNumericSequence)
  context = ref:(CollectionContext)
  type = "part"
  template = ref:(PartLabelTemplate)
}

LabelTemplate "ClauseLabelTemplate" {
  pattern = "%pn.%n"
}

LabelTemplate "ClauseGlobalLabelTemplate" {
  pattern = "Clause %pn.%n"
}

Labeller "ClauseLabeller" {
  id = "clause_labeller"
  sequence = ref:(DecimalNumericSequence)
  context = ref:(PartContext)
  parent = ref:(PartLabeller)
  type = "clause"
  template = ref:(ClauseLabelTemplate)
  global_template = ref:(ClauseGlobalLabelTemplate)
}

LabelTemplate "CitationLabelTemplate" {
  pattern = "see %target"
}

Labeller "CitationLabeller" {
  id = "citation_labeller"
  context = ref:(PartContext)
  type = "citation"
  template = ref:(CitationLabelTemplate)
}

LabelTemplate "CrossCitationLabelTemplate" {
  pattern = "see %target of %target_parent"
}

Labeller "CrossCitationLabeller" {
  id = "cross_citation_labeller"
  context = ref:(PartContext)
  type = "cross_citation"
  template = ref:(CrossCitationLabelTemplate)
}

LabelTemplate "FormsLabelTemplate" {
  pattern = "%target|%target_assignment|%target_h|%target_parent"
}

Labeller "FormsLabeller" {
  id = "forms_labeller"
  context = ref:(PartContext)
  type = "forms_citation"
  template = ref:(FormsLabelTemplate)
}
`;

function el(type: string, id: string): Element {
  return new Element({ type, id });
}

function citation(type: string, id: string, target: string | null): Element {
  return new Element({ type, id, target });
}

function part(id: string, children: Element[]): Element {
  return new Element({ type: "part", id, context: "PartContext", children });
}

/**
 * Two parts; part 1 cites a clause of part 2 (a forward reference), a
 * forms citation reads every target form, and part 2 cites a clause of
 * part 1 in the cross-part wording.
 */
function collection(): Element {
  return new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [
      part("p1", [
        el("clause", "p1_c1"),
        new Element({
          type: "clause",
          id: "p1_c2",
          children: [
            citation("citation", "p1_cit", "p2_c1"),
            citation("forms_citation", "p1_forms", "p2_c2"),
          ],
        }),
      ]),
      part("p2", [
        el("clause", "p2_c1"),
        new Element({
          type: "clause",
          id: "p2_c2",
          children: [citation("cross_citation", "p2_cit", "p1_c2")],
        }),
      ]),
    ],
  });
}

function labelOf(engine: Engine, id: string): Label {
  const label = engine.result.labelsByElementId()[id];
  if (!label) assert.fail(`no label for ${id}`);
  return label;
}

function labelError(engine: Engine, tree: Element): string {
  try {
    engine.label(tree);
  } catch (err: any) {
    return String(err?.message ?? err);
  }
  assert.fail("expected label() to fail");
}

test("a collection is one tree and a citation renders its target's label", async () => {
  const profile = await loadLml(COLLECTION_PROFILE);
  const tree = collection();
  const engine = new Engine(profile).label(tree);

  // The parts and clauses number per part, the tree's own contexts
  // doing the scoping — no collection concept in the engine.
  assert.strictEqual(labelOf(engine, "p1").value, "Part 1");
  assert.strictEqual(labelOf(engine, "p2").value, "Part 2");
  assert.strictEqual(labelOf(engine, "p1_c1").value, "1.1");
  assert.strictEqual(labelOf(engine, "p1_c1").reference, "Clause 1.1");
  assert.strictEqual(labelOf(engine, "p2_c1").value, "2.1");
  assert.strictEqual(labelOf(engine, "p2_c1").reference, "Clause 2.1");

  // `%target` is the target's reference form; the target is later in
  // the walk (a forward reference).
  assert.strictEqual(labelOf(engine, "p1_cit").value, "see Clause 2.1");
  assert.strictEqual(
    labelOf(engine, "p1_forms").value,
    "Clause 2.2|2.2|2.2|Part 2",
  );
  // `%target_parent` is the global label of the target's carrier: the
  // "of Part 1" of a reference into another part.
  assert.strictEqual(
    labelOf(engine, "p2_cit").value,
    "see Clause 1.2 of Part 1",
  );
});

test("target references chain and resolve recursively", async () => {
  const profile = await loadLml(COLLECTION_PROFILE);
  const p1 = part("p1", [
    el("clause", "p1_c1"),
    el("clause", "p1_c2"),
    // A citation of a citation: its target's own label is a reference.
    citation("citation", "first", "p1_c2"),
    citation("citation", "second", "first"),
  ]);
  const tree = new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [p1],
  });
  const engine = new Engine(profile).label(tree);
  assert.strictEqual(labelOf(engine, "first").value, "see Clause 1.2");
  assert.strictEqual(labelOf(engine, "second").value, "see see Clause 1.2");
});

test("target errors name the problem", async () => {
  const profile = await loadLml(COLLECTION_PROFILE);

  // A target id that names no labeled element.
  let tree = new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [part("p1", [citation("citation", "c", "absent")])],
  });
  let err = labelError(new Engine(profile), tree);
  assert.match(err, /target reference names no labeled element: "absent"/);

  // `%target` on an element that carries no target.
  tree = new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [part("p1", [citation("citation", "c", null)])],
  });
  err = labelError(new Engine(profile), tree);
  assert.match(err, /uses %target but the element has no target/);

  // A cycle through two citations.
  tree = new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [
      part("p1", [
        citation("citation", "a", "b"),
        citation("citation", "b", "a"),
      ]),
    ],
  });
  err = labelError(new Engine(profile), tree);
  assert.match(err, /cyclic target reference/);

  // `%target_h` on a target that carries no hierarchical label.
  tree = new Element({
    type: "collection",
    id: "coll",
    context: "CollectionContext",
    children: [
      part("p1", [
        citation("citation", "seqless", "p1_c1"),
        el("clause", "p1_c1"),
        citation("forms_citation", "f", "seqless"),
      ]),
    ],
  });
  err = labelError(new Engine(profile), tree);
  assert.match(err, /has no hierarchical label/);
});

test("relabel re-resolves target references", async () => {
  const profile = await loadLml(COLLECTION_PROFILE);
  const tree = collection();
  const engine = new Engine(profile).label(tree);
  assert.strictEqual(
    labelOf(engine, "p2_cit").value,
    "see Clause 1.2 of Part 1",
  );

  // Insert a clause before p1_c2: every later clause of part 1 moves
  // by one, and the citation in part 2 must follow its target.
  const moved = part("p1", [
    el("clause", "p1_c1"),
    el("clause", "p1_new"),
    new Element({
      type: "clause",
      id: "p1_c2",
      children: [
        citation("citation", "p1_cit", "p2_c1"),
        citation("forms_citation", "p1_forms", "p2_c2"),
      ],
    }),
  ]);
  engine.relabel([0], moved);
  assert.strictEqual(labelOf(engine, "p1_c2").value, "1.3");
  assert.strictEqual(
    labelOf(engine, "p2_cit").value,
    "see Clause 1.3 of Part 1",
  );
  assert.strictEqual(labelOf(engine, "p1_cit").value, "see Clause 2.1");

  // The relabel equals a full label of the edited tree.
  const edited = collection();
  edited.children[0] = moved;
  const full = new Engine(profile).label(edited);
  for (const [id, label] of Object.entries(full.result.labelsByElementId())) {
    assert.strictEqual(
      labelOf(engine, id).value,
      label.value,
      `label of ${id} after relabel`,
    );
    assert.strictEqual(
      labelOf(engine, id).reference,
      label.reference,
      `reference of ${id} after relabel`,
    );
  }
});
