/**
 * Anchors (kaleidl/kaleidl-rs#136, kaleidl/kaleidl-ts#123): a Labeller's
 * optional `anchor` inline template pattern renders after the local
 * label, with the same bindings plus `self` = the local label, target
 * markers resolved like label templates, document-wide uniqueness
 * suffixing (`base`, `base-2`, ...), an empty rendering assigning no
 * anchor, and the anchor carried on the Label, the manifest and
 * `Result.anchorsByElementId`. Relabel recomputes anchors so it equals
 * a fresh label of the edited tree.
 */
import { test } from "node:test";
import assert from "node:assert";
import {
  Element,
  Engine,
  labelManifest,
  loadProfile,
  loadProfileCompiled,
  profileToCompiled,
  profileToLml,
} from "../src/index.js";
import { loadLml } from "../src/node.js";

const ANCHOR_YAML = `
schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Anchor style"
    contexts: [ref: DocContext, ref: ClauseContext]
    labellers:
      - "id:clause_labeller"
      - "id:subclause_labeller"
      - "id:note_labeller"
      - "id:figure_labeller"
      - "id:table_labeller"
      - "id:citation_labeller"
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: ClauseContext
  type: LabelContext
  properties: { name: clause, parent: { ref: DocContext } }
- name: PlainTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: FigureTemplate
  type: LabelTemplate
  properties: { pattern: "Figure %n" }
- name: TableTemplate
  type: LabelTemplate
  properties: { pattern: "Table %n" }
- name: CitationTemplate
  type: LabelTemplate
  properties: { pattern: "see %target" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: { ref: DocContext }
    type: clause
    sequence: { ref: DecimalNumericSequence }
    template: [ref: PlainTemplate]
    anchor: "clause-%h"
- name: subclause_labeller
  type: Labeller
  properties:
    id: subclause_labeller
    context: { ref: ClauseContext }
    parent: { ref: clause_labeller }
    type: subclause
    sequence: { ref: DecimalNumericSequence }
    template: [ref: PlainTemplate]
    anchor: "sub-%h-%n"
- name: note_labeller
  type: Labeller
  properties:
    id: note_labeller
    context: { ref: ClauseContext }
    parent: { ref: clause_labeller }
    type: note
    sequence: { ref: DecimalNumericSequence }
    template: [ref: PlainTemplate]
    anchor: "note-%n"
- name: figure_labeller
  type: Labeller
  properties:
    id: figure_labeller
    context: { ref: ClauseContext }
    type: figure
    sequence: { ref: DecimalNumericSequence }
    template: [ref: FigureTemplate]
    anchor: ""
- name: table_labeller
  type: Labeller
  properties:
    id: table_labeller
    context: { ref: ClauseContext }
    type: table
    sequence: { ref: DecimalNumericSequence }
    template: [ref: TableTemplate]
- name: citation_labeller
  type: Labeller
  properties:
    id: citation_labeller
    context: { ref: ClauseContext }
    type: citation
    template: [ref: CitationTemplate]
    anchor: "ref-%target_assignment"
`;

const TREE = {
  type: "document",
  id: "doc",
  context: "DocContext",
  children: [
    {
      type: "clause",
      id: "c1",
      context: "ClauseContext",
      children: [
        { type: "subclause", id: "s1" },
        { type: "note", id: "n1" },
        { type: "note", id: "n2" },
      ],
    },
    {
      type: "clause",
      id: "c2",
      context: "ClauseContext",
      children: [
        { type: "note", id: "n3" },
        { type: "note", id: "n4" },
        { type: "figure", id: "f1" },
        { type: "table", id: "t1" },
        { type: "citation", id: "cite", target: "c1" },
      ],
    },
  ],
};

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    target: node.target,
    children: (node.children ?? []).map(build),
  });
}

function anchorProfile() {
  return loadProfile(ANCHOR_YAML);
}

test("an anchor is the labeller's pattern rendered with the local bindings", () => {
  const engine = new Engine(anchorProfile()).label(build(TREE));
  const labels = engine.result.labelsByElementId();
  assert.deepStrictEqual(
    engine.result.anchorsByElementId(),
    {
      c1: "clause-1",
      s1: "sub-1.1-1",
      n1: "note-1",
      n2: "note-2",
      c2: "clause-2",
      n3: "note-1-2",
      n4: "note-2-2",
      cite: "ref-1",
    },
    "first occurrence keeps the base anchor; collisions take -2, -3, ...",
  );
  assert.strictEqual(labels.c1.anchor, "clause-1");
  assert.strictEqual(labels.n3.anchor, "note-1-2");
  assert.strictEqual(labels.cite.anchor, "ref-1");
  // An empty anchor pattern and a labeller without one assign none.
  assert.strictEqual(labels.f1.anchor, null);
  assert.strictEqual(labels.t1.anchor, null);
  assert.strictEqual(labels.c1.value, "1", "the assignment is unaffected");
});

test("anchorsByElementId follows labelsByElementId's id rules", () => {
  const engine = new Engine(anchorProfile()).label(build(TREE));
  const map = engine.result.anchorsByElementId();
  assert.deepStrictEqual(Object.keys(map), [
    "c1",
    "s1",
    "n1",
    "n2",
    "c2",
    "n3",
    "n4",
    "cite",
  ]);
  for (const [id, anchor] of Object.entries(map)) {
    assert.strictEqual(engine.result.labelsByElementId()[id].anchor, anchor, id);
  }
  // Elements without an id are omitted; a repeated id keeps its first
  // position and takes the last anchor it renders; a later label with
  // no anchor leaves an earlier anchor standing.
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "clause", id: "dup", context: "ClauseContext" }),
      new Element({ type: "clause", id: "", context: "ClauseContext" }),
      new Element({ type: "clause", id: "dup", context: "ClauseContext" }),
      new Element({
        type: "clause",
        id: "mixed",
        context: "ClauseContext",
        children: [new Element({ type: "figure", id: "mixed" })],
      }),
    ],
  });
  const result = new Engine(anchorProfile()).label(tree).result;
  assert.deepStrictEqual(result.anchorsByElementId(), {
    dup: "clause-3",
    mixed: "clause-4",
  });
  assert.deepStrictEqual(Object.keys(result.anchorsByElementId()), ["dup", "mixed"]);
  assert.strictEqual(result.labelsByElementId().dup.anchor, "clause-3");
  assert.strictEqual(result.labelsByElementId().mixed.anchor, null);
});

test("the manifest carries anchor, null when absent", () => {
  const engine = new Engine(anchorProfile()).label(build(TREE));
  const manifest = engine.result.manifest();
  assert.deepStrictEqual(manifest.c1, {
    assignment: "1",
    reference: "1",
    hierarchical: "1",
    sequence_value: "1",
    position: 1,
    labeller_id: "clause_labeller",
    anchor: "clause-1",
  });
  assert.strictEqual(manifest.n3.anchor, "note-1-2");
  assert.strictEqual(manifest.f1.anchor, null);
  assert.strictEqual(manifest.t1.anchor, null);
  assert.deepStrictEqual(Object.keys(manifest.c1), [
    "assignment",
    "reference",
    "hierarchical",
    "sequence_value",
    "position",
    "labeller_id",
    "anchor",
  ]);
  assert.deepStrictEqual(
    labelManifest(engine.result.labelsByElementId().c1),
    manifest.c1,
  );
  assert.deepStrictEqual(JSON.parse(engine.result.manifestJson()), manifest);
});

test("anchor collisions keep trying base-2, base-3, ...", () => {
  // Three notes in three clauses all render anchor "note-1": the first
  // keeps the base form, the others take note-1-2 and note-1-3.
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      { c: 1, notes: ["a"] },
      { c: 2, notes: ["b"] },
      { c: 3, notes: ["c"] },
    ].flatMap((spec) => [
      new Element({
        type: "clause",
        id: `c${spec.c}`,
        context: "ClauseContext",
        children: spec.notes.map(
          (note) => new Element({ type: "note", id: `n-${note}` }),
        ),
      }),
    ]),
  });
  const anchors = new Engine(anchorProfile()).label(tree).result.anchorsByElementId();
  assert.deepStrictEqual(anchors, {
    c1: "clause-1",
    "n-a": "note-1",
    c2: "clause-2",
    "n-b": "note-1-2",
    c3: "clause-3",
    "n-c": "note-1-3",
  });
});

test("the anchor property round-trips YAML, compiled and LML realizations", async () => {
  const profile = anchorProfile();
  assert.strictEqual(profile.labeller("clause_labeller")?.properties.anchor, "clause-%h");

  const compiled = loadProfileCompiled(profileToCompiled(profile));
  assert.strictEqual(compiled.labeller("clause_labeller")?.properties.anchor, "clause-%h");

  const lml = profileToLml(profile);
  assert.match(lml, /anchor = "clause-%h"/);
  assert.match(lml, /anchor = ""/);
  const fromLml = await loadLml(lml);
  assert.strictEqual(fromLml.labeller("clause_labeller")?.properties.anchor, "clause-%h");
  assert.strictEqual(fromLml.labeller("figure_labeller")?.properties.anchor, "");

  const fresh = new Engine(profile).label(build(TREE)).result;
  for (const candidate of [compiled, fromLml]) {
    const result = new Engine(candidate).label(build(TREE)).result;
    assert.deepStrictEqual(result.anchorsByElementId(), fresh.anchorsByElementId());
    assert.deepStrictEqual(result.manifest(), fresh.manifest());
  }
});

test("relabel recomputes anchors and equals a fresh label of the edited tree", () => {
  const profile = anchorProfile();
  const full = (node: any) => new Engine(profile).label(build(node)).result;

  // Drop n2 from c1: n4's base anchor note-2 is freed, so the fresh
  // label gives it note-2, while n3 keeps note-1-2. The incremental
  // relabel must recompute uniqueness for the whole document.
  const edited = structuredClone(TREE);
  edited.children[0].children = edited.children[0].children.filter(
    (child: any) => child.id !== "n2",
  );
  const incremental = new Engine(profile).label(build(TREE));
  assert.strictEqual(incremental.relabel([0], build(edited.children[0])), incremental);
  const fresh = full(edited);
  assert.deepStrictEqual(incremental.result.anchorsByElementId(), fresh.anchorsByElementId());
  assert.deepStrictEqual(incremental.result.manifest(), fresh.manifest());
  assert.deepStrictEqual(
    [...incremental.result].map((label) => ({ ...label })),
    [...fresh].map((label) => ({ ...label })),
  );
  assert.strictEqual(incremental.result.anchorsByElementId().n4, "note-2");
  assert.strictEqual(incremental.result.anchorsByElementId().n3, "note-1-2");

  // Appending a child to c2 shifts nothing before it; a fresh label
  // still matches the relabeled result.
  const appended = structuredClone(TREE);
  appended.children[1].children.push({ type: "note", id: "n5" });
  const engine2 = new Engine(profile).label(build(TREE));
  engine2.relabel([1], build(appended.children[1]));
  const fresh2 = full(appended);
  assert.deepStrictEqual(engine2.result.anchorsByElementId(), fresh2.anchorsByElementId());
  assert.deepStrictEqual(engine2.result.manifest(), fresh2.manifest());
});

test("relabel anchor parity holds for every subtree edit", () => {
  const profile = anchorProfile();
  const allPaths = (node: any, prefix: number[] = [], out: number[][] = []): number[][] => {
    out.push(prefix);
    (node.children ?? []).forEach((child: any, index: number) =>
      allPaths(child, [...prefix, index], out),
    );
    return out;
  };
  const at = (root: any, path: number[]): any => {
    let node = root;
    for (const index of path) node = node.children[index];
    return node;
  };
  const replaceAt = (root: any, path: number[], replacement: any): any => {
    const copy = structuredClone(root);
    if (path.length === 0) return structuredClone(replacement);
    let parent = copy;
    for (const index of path.slice(0, -1)) parent = parent.children[index];
    parent.children[path[path.length - 1]] = structuredClone(replacement);
    return copy;
  };
  const mutate = (node: any, kind: number): any => {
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
  };
  for (const path of allPaths(TREE)) {
    for (let kind = 0; kind < 3; kind++) {
      const replaced = mutate(at(TREE, path), kind);
      const edited = replaceAt(TREE, path, replaced);
      const want = new Engine(profile).label(build(edited));
      const got = new Engine(profile).label(build(TREE));
      got.relabel(path, build(replaced));
      const context = `path ${JSON.stringify(path)} kind ${kind}`;
      assert.deepStrictEqual(
        got.result.anchorsByElementId(),
        want.result.anchorsByElementId(),
        `anchors differ: ${context}`,
      );
      assert.deepStrictEqual(got.result.manifest(), want.result.manifest(), `manifest: ${context}`);
      assert.deepStrictEqual(
        [...got.result].map((label) => ({ ...label })),
        [...want.result].map((label) => ({ ...label })),
        `labels differ: ${context}`,
      );
    }
  }
});

test("anchor bindings: %self, %pn, %parent, %h and {key} term tokens", () => {
  const profile = loadProfile(`
schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Binding style"
    contexts: [ref: DocContext, ref: ClauseContext]
    labellers:
      - "id:clause_labeller"
      - "id:note_labeller"
      - "id:empty_labeller"
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: ClauseContext
  type: LabelContext
  properties: { name: clause, parent: { ref: DocContext } }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: ClauseGlobalTemplate
  type: LabelTemplate
  properties: { pattern: "Clause %n" }
- name: NoteTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: EmptyTemplate
  type: LabelTemplate
  properties: { pattern: "E" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: { ref: DocContext }
    type: clause
    sequence: { ref: DecimalNumericSequence }
    template: [ref: ClauseTemplate]
    global_template: [ref: ClauseGlobalTemplate]
    anchor: "c-%self-%h"
- name: note_labeller
  type: Labeller
  properties:
    id: note_labeller
    context: { ref: ClauseContext }
    parent: { ref: clause_labeller }
    type: note
    sequence: { ref: DecimalNumericSequence }
    template: [ref: NoteTemplate]
    anchor: "n-%pn-%parent-%h-{note}"
- name: empty_labeller
  type: Labeller
  properties:
    id: empty_labeller
    context: { ref: DocContext }
    type: empty
    template: [ref: EmptyTemplate]
    anchor: "%parent"
`);
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({
        type: "clause",
        id: "c1",
        context: "ClauseContext",
        children: [new Element({ type: "note", id: "n1" })],
      }),
      new Element({ type: "empty", id: "e1" }),
    ],
  });
  const result = new Engine(profile).label(tree).result;
  assert.deepStrictEqual(result.anchorsByElementId(), {
    c1: "c-1-1",
    n1: "n-1-Clause 1-1.1-NOTE",
  });
  const labels = result.labelsByElementId();
  assert.strictEqual(labels.c1.value, "1");
  assert.strictEqual(labels.c1.reference, "Clause 1");
  // `%parent` on an element whose carrier is unlabeled renders empty:
  // no anchor, not an error.
  assert.strictEqual(labels.e1.value, "E");
  assert.strictEqual(labels.e1.anchor, null);
  assert.strictEqual(result.manifest().e1.anchor, null);
});
