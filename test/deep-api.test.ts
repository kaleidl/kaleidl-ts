/**
 * Deep-API surface from the testsuite parity audit
 * (docs/api-parity.md, kaleidl#28 item 3):
 *
 * * the full Label surface captured during the walk and the
 *   Runtime::Result it collects (labelsByElementId, labelFor /
 *   localFor / globalFor, size, isEmpty, document-order iteration);
 * * Profile's named instance tables (labeller / labellerById /
 *   context / template / sequence and the four name listings);
 * * the public sequence evaluator Sequences.value_for with the
 *   default registry (valueFor / lookupSequence / DEFAULT_SEQUENCES);
 * * the ContentElement builder (definition, addChild, depth-first
 *   iteration).
 *
 * The deep-label expectation for the golden tree is the Ruby
 * reference's own walk over the same profile and tree (captured from
 * kaleidl 0.1.7: hierarchical, sequence_value, position, labeller_id).
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_SEQUENCES,
  Element,
  Engine,
  loadProfile,
  labelManifest,
  Resolver,
  lookupSequence,
  valueFor,
  Profile,
  Result,
} from "../src/index.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

// Trees are built through the real builder API (ContentElement in the
// gem): addChild and depth-first iteration, not bare object literals.
function loadTree(name: string): Element {
  const data = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "documents", name), "utf-8"),
  );
  const build = (node: any): Element =>
    new Element({
      type: node.type,
      id: node.id,
      context: node.context,
      children: (node.children ?? []).map(build),
    });
  return build(data.root);
}

function loadVectorProfile(name: string): Profile {
  return loadProfile(
    fs.readFileSync(path.join(VECTORS, "profiles", name), "utf-8"),
  );
}

function loadExpected(name: string): Record<string, any> {
  return JSON.parse(
    fs.readFileSync(path.join(VECTORS, "expected", name), "utf-8"),
  );
}

// The Ruby reference's walk over the ISO/IEC profile and the golden
// tree: [hierarchical, sequenceValue, position, labellerId] per
// element id (kaleidl 0.1.7, lib/kaleidl/runtime/engine.rb#build_label).
const GOLDEN_DEEP_LABELS: Record<string, [string, string, number, string]> = {
  scope: ["1", "1", 1, "clause_labeller"],
  general: ["1.1", "1", 1, "subclause_labeller"],
  requirements: ["2", "2", 2, "clause_labeller"],
  fig_arch: ["1", "1", 1, "figure_labeller"],
  tab_params: ["1", "1", 1, "table_labeller"],
  form_load: ["1", "1", 1, "formula_labeller"],
  list_config: ["1", "1", 1, "list_labeller"],
  li_a: ["a", "a", 1, "ordered_list_item_level1_labeller"],
  note_single: ["1", "1", 1, "note_labeller"],
  compliance: ["3", "3", 3, "clause_labeller"],
  example_1: ["1", "1", 1, "example_labeller"],
  annex_a: ["A", "A", 1, "annex_labeller"],
  annex_a_intro: ["A.1", "1", 1, "annex_clause_labeller"],
  fig_a1: ["A.1", "1", 1, "annex_figure_labeller"],
  fig_a1_a: ["A.1.a", "a", 1, "subfigure_labeller"],
  tab_a1: ["A.1", "1", 1, "annex_table_labeller"],
  annex_b: ["B", "B", 2, "annex_labeller"],
};

function goldenResult(): { engine: Engine; result: Result } {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const engine = new Engine(profile).label(loadTree("golden-tree.json"));
  return { engine, result: engine.result };
}

test("Result.labelsByElementId matches the golden vector map", () => {
  const { engine, result } = goldenResult();
  const got: Record<string, any> = {};
  for (const [id, label] of Object.entries(result.labelsByElementId())) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepStrictEqual(got, loadExpected("golden-tree-labels.json"));
  assert.strictEqual(result.size, Object.keys(got).length);
  assert.strictEqual(result.length, result.size);
  assert.strictEqual(result.isEmpty(), false);
  // The legacy engine.labels Map keeps working, over the same objects.
  assert.strictEqual(engine.labels.size, result.size);
});

test("Result.manifest carries every label record in document order", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const tree = loadTree("golden-tree.json");
  const result = new Engine(profile).label(tree).result;
  const manifest = result.manifest();
  // Document order is the walk's: the labeled elements' ids as the
  // tree yields them.
  const labeledIds: string[] = [];
  for (const element of tree) {
    if (result.labelFor(element) !== null) labeledIds.push(element.id);
  }
  assert.deepStrictEqual(Object.keys(manifest), labeledIds);
  const expected = loadExpected("golden-tree-labels.json");
  for (const [id, entry] of Object.entries(manifest)) {
    assert.deepStrictEqual(
      entry,
      labelManifest(result.labelsByElementId()[id]),
      `${id}: the entry is the label's own record`,
    );
    assert.deepStrictEqual(Object.keys(entry), [
      "assignment",
      "reference",
      "hierarchical",
      "sequence_value",
      "position",
      "labeller_id",
      "anchor",
    ]);
    assert.strictEqual(entry.assignment, expected[id].assignment, id);
    assert.strictEqual(entry.reference, expected[id].reference, id);
    // The golden profile declares no anchor on any labeller.
    assert.strictEqual(entry.anchor, null, id);
  }
  // The provenance behind three golden-tree labels.
  assert.deepStrictEqual(manifest.scope, {
    assignment: "1",
    reference: "Clause 1",
    hierarchical: "1",
    sequence_value: "1",
    position: 1,
    labeller_id: "clause_labeller",
    anchor: null,
  });
  assert.strictEqual(manifest.general.hierarchical, "1.1");
  assert.strictEqual(manifest.fig_arch.labeller_id, "figure_labeller");
  assert.strictEqual(manifest.note_single.reference, "Clause 2, NOTE");
  assert.strictEqual(manifest.note_single.labeller_id, "note_labeller");
  // The text form is the same manifest, newline-terminated.
  const text = result.manifestJson();
  assert.ok(text.endsWith("\n"));
  assert.deepStrictEqual(JSON.parse(text), manifest);
});

test("the full Label surface matches the Ruby reference walk of the golden tree", () => {
  const { result } = goldenResult();
  const byId = result.labelsByElementId();
  assert.deepStrictEqual(Object.keys(byId).sort(), Object.keys(GOLDEN_DEEP_LABELS).sort());
  for (const [id, [hierarchical, sequenceValue, position, labellerId]] of
    Object.entries(GOLDEN_DEEP_LABELS)) {
    const label = byId[id];
    assert.ok(label, `no label for ${id}`);
    assert.strictEqual(label.hierarchical, hierarchical, `${id}.hierarchical`);
    assert.strictEqual(label.sequenceValue, sequenceValue, `${id}.sequenceValue`);
    assert.strictEqual(label.position, position, `${id}.position`);
    assert.strictEqual(label.labellerId, labellerId, `${id}.labellerId`);
    assert.strictEqual(label.contentElement, id, `${id}.contentElement`);
  }
});

test("hierarchical is the dotted ancestor-chain path", () => {
  const { result } = goldenResult();
  const byId = result.labelsByElementId();
  assert.strictEqual(byId.scope.hierarchical, "1");
  assert.strictEqual(byId.general.hierarchical, "1.1");
  assert.strictEqual(byId.annex_a.hierarchical, "A");
  assert.strictEqual(byId.annex_a_intro.hierarchical, "A.1");
  assert.strictEqual(byId.fig_a1_a.hierarchical, "A.1.a");
  assert.strictEqual(byId.annex_b.hierarchical, "B");
});

test("clause positions match the assignment numbers", () => {
  const { result } = goldenResult();
  const byId = result.labelsByElementId();
  assert.strictEqual(byId.scope.position, 1);
  assert.strictEqual(byId.scope.value, "1");
  assert.strictEqual(byId.requirements.position, 2);
  assert.strictEqual(byId.requirements.value, "2");
  assert.strictEqual(byId.compliance.position, 3);
  assert.strictEqual(byId.compliance.value, "3");
});

test("sequenceValue spot-checks: alpha annexes and the Roman-upper registry entry", () => {
  const { result } = goldenResult();
  const byId = result.labelsByElementId();
  assert.strictEqual(byId.annex_a.sequenceValue, "A");
  assert.strictEqual(byId.annex_b.sequenceValue, "B");
  // Registry lookup: the gem's Sequences::Registry defaults.
  const romanUpper = lookupSequence("RomanUpperNumericSequence");
  assert.ok(romanUpper);
  assert.strictEqual(valueFor(romanUpper!, 3), "III");
  assert.strictEqual(valueFor(romanUpper!, 4), "IV");
  assert.strictEqual(valueFor(DEFAULT_SEQUENCES.GreekUpperCharacterSequence, 2), "Β");
  assert.strictEqual(valueFor(DEFAULT_SEQUENCES.HebrewNumericSequence, 22), "ת");
  assert.strictEqual(valueFor(DEFAULT_SEQUENCES.ArabicIndicNumericSequence, 1), "١");
  assert.strictEqual(lookupSequence("NoSuchSequence"), null);
});

test("Profile.labellerById round-trips the labeller tables", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const clause = profile.labeller("ClauseLabeller");
  assert.strictEqual(clause?.properties?.id, "clause_labeller");
  assert.strictEqual(profile.labellerById("clause_labeller")?.name, "ClauseLabeller");
  const annex = profile.labellerById("annex_labeller");
  assert.strictEqual(annex?.name, "AnnexLabeller");
  assert.strictEqual(annex?.type, "Labeller");
  // The labels' labellerId resolves back through the table.
  const { result } = goldenResult();
  const byId = result.labelsByElementId();
  assert.strictEqual(
    profile.labellerById(byId.annex_a.labellerId!)?.name,
    "AnnexLabeller",
  );
  assert.strictEqual(profile.labellerById("bogus_labeller"), null);
});

test("Profile named tables list exactly the typed instances", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  assert.strictEqual(profile.labellerNames.length, 31);
  assert.ok(profile.labellerNames.includes("ClauseLabeller"));
  assert.ok(profile.labellerNames.includes("AnnexSubclauseLabeller"));
  assert.strictEqual(profile.contextNames.length, 11);
  assert.ok(profile.contextNames.includes("DocumentContext"));
  assert.ok(profile.contextNames.includes("ClauseContext"));
  assert.ok(profile.templateNames.includes("ClauseLabelTemplate"));
  assert.ok(profile.templateNames.includes("AnnexGlobalLabelTemplate"));
  // The ISO/IEC profile declares no sequence instances: its sequences
  // are registry builtins, and Profile.sequence only sees instances.
  assert.deepStrictEqual(profile.sequenceNames, []);
  assert.strictEqual(profile.sequence("DecimalNumericSequence"), null);
  assert.strictEqual(profile.template("ClauseLabelTemplate")?.type, "LabelTemplate");
  assert.strictEqual(profile.context("ClauseContext")?.type, "LabelContext");
  assert.strictEqual(profile.labeller("Nope"), null);
  // Listings agree with the lookups for every entry.
  for (const name of profile.labellerNames) {
    assert.strictEqual(profile.labeller(name)?.type, "Labeller");
  }
  for (const name of profile.contextNames) {
    assert.strictEqual(profile.context(name)?.type, "LabelContext");
  }
  for (const name of profile.templateNames) {
    assert.strictEqual(profile.template(name)?.type, "LabelTemplate");
  }
});

test("Profile.style, element and label tables match the gem", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  assert.strictEqual(profile.style?.name, "ISOIECLabelStyle");
  assert.strictEqual(profile.style?.type, "LabelStyle");
  const withModels = new Profile({
    S: { name: "S", type: "LabelStyle", properties: {} },
    CE: { name: "CE", type: "ContentElement", properties: {} },
    L: { name: "L", type: "Label", properties: {} },
  });
  assert.strictEqual(withModels.style?.name, "S");
  assert.strictEqual(withModels.element("CE")?.name, "CE");
  assert.strictEqual(withModels.label("L")?.name, "L");
  assert.strictEqual(withModels.element("S"), null);
  assert.strictEqual(withModels.label("CE"), null);
});

test("Resolver validates LabelStyle references and exposes the gem accessors", () => {
  const missing = new Profile({
    S: {
      name: "S",
      type: "LabelStyle",
      properties: { name: "S", labellers: ["id:nope"] },
    },
    DocumentContext: {
      name: "DocumentContext",
      type: "LabelContext",
      properties: { name: "document" },
    },
  });
  assert.throws(
    () => new Resolver(missing),
    /references undefined instances: id:nope/,
  );
  const badContext = new Profile({
    L: {
      name: "L",
      type: "Labeller",
      properties: { id: "l", context: { ref: "NoSuch" }, type: "clause" },
    },
  });
  assert.throws(() => new Resolver(badContext), /references undefined context/);

  const resolver = new Resolver(loadVectorProfile("iso_iec_label_style.yaml"));
  assert.strictEqual(resolver.contextName("ClauseContext"), "clause");
  assert.ok(resolver.contextsWithParent("ClauseContext").includes("SubclauseContext"));
  assert.ok(resolver.contextsNamed("clause").includes("ClauseContext"));
  assert.strictEqual(
    resolver.lookupSequence("DecimalNumericSequence")?.name,
    "DecimalNumericSequence",
  );
  assert.strictEqual(resolver.sequenceValue("DecimalNumericSequence", 2), "2");
  assert.strictEqual(resolver.sequenceValue("", 2), null);
  assert.throws(() => resolver.sequenceValue("NoSuchSequence", 1), /undefined sequence/);
  assert.strictEqual(
    resolver.descendantLabeller("ClauseLabeller", "SubclauseLabeller"),
    true,
  );
  assert.strictEqual(
    resolver.descendantLabeller("SubclauseLabeller", "ClauseLabeller"),
    false,
  );
  const subclause = resolver.profile.labeller("SubclauseLabeller");
  assert.ok(subclause);
  assert.strictEqual(resolver.parentLabellerName(subclause!), "ClauseLabeller");
});

test("valueFor reproduces the sequences-tree expected values", () => {
  const profile = loadVectorProfile("mn112-sequences.yaml");
  // Profile-declared sequence instances over the named table.
  assert.deepStrictEqual(profile.sequenceNames, [
    "Mn112ThreeIncrementSequence",
    "Mn112CycleSequence",
    "Mn112RepeatCharacterSequence",
    "Mn112DoubleCharacterSequence",
    "Mn112PrefixCharacterSequence",
    "Mn112SuffixCharacterSequence",
  ]);
  const cycle = profile.sequence("Mn112CycleSequence")!;
  assert.strictEqual(cycle.properties.cycle_length, 2);
  // t3 renders "Table 11": the bijective two-digit decomposition of 3.
  assert.strictEqual(valueFor(cycle, 3), "11");
  const threeUp = profile.sequence("Mn112ThreeIncrementSequence")!;
  assert.strictEqual(valueFor(threeUp, 1), "3");
  assert.strictEqual(valueFor(threeUp, 2), "6");
  const prefix = profile.sequence("Mn112PrefixCharacterSequence")!;
  assert.strictEqual(valueFor(prefix, 3), "XC");
  // Cyrillic upper comes from the registry, not the profile.
  assert.strictEqual(
    valueFor(lookupSequence("CyrillicUpperCharacterSequence")!, 1),
    "А",
  );

  // And the whole tree still walks to the expected map.
  const engine = new Engine(profile).label(loadTree("sequences-tree.json"));
  const got: Record<string, any> = {};
  for (const [id, label] of Object.entries(engine.result.labelsByElementId())) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepStrictEqual(got, loadExpected("sequences-tree-labels.json"));
});

test("Result looks up by element identity; id-less elements stay out of labelsByElementId", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const doc = new Element({
    type: "document",
    id: "doc",
    context: "DocumentContext",
    definition: "the container",
  });
  const clause = doc.addChild(
    new Element({ type: "clause", id: "c1", context: "ClauseContext" }),
  );
  const note = clause.addChild(new Element({ type: "note" }));
  const engine = new Engine(profile).label(doc);
  const result = engine.result;

  assert.strictEqual(result.isEmpty(), false);
  assert.strictEqual(result.size, 2);
  assert.strictEqual(result.length, 2);

  const [first, second] = [...result];
  assert.strictEqual(first, result.labelFor(clause));
  assert.strictEqual(second, result.labelFor(note));
  assert.strictEqual(result.localFor(clause), "1");
  assert.strictEqual(result.globalFor(clause), "Clause 1");
  assert.strictEqual(result.localFor(note), "NOTE");
  assert.strictEqual(result.globalFor(note), "Clause 1, NOTE");
  assert.strictEqual(result.labelFor(doc), null);
  assert.strictEqual(result.localFor(doc), null);
  assert.strictEqual(result.globalFor(doc), null);

  // The id-less note is labeled yet omitted from the id table.
  const byId = result.labelsByElementId();
  assert.deepStrictEqual(Object.keys(byId), ["c1"]);
  assert.strictEqual(byId.c1, result.labelFor(clause));
  // Legacy map and Result share the same Label objects.
  assert.strictEqual(engine.labels.get("c1"), byId.c1);
});

test("Result of a fresh engine is empty; lookups are identity-keyed", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const fresh = new Engine(profile);
  assert.strictEqual(fresh.result.isEmpty(), true);
  assert.strictEqual(fresh.result.size, 0);
  assert.deepStrictEqual([...fresh.result], []);

  const { result } = goldenResult();
  assert.strictEqual(result.size, 17);
  // First walk-planned label is the scope clause, last is annex_b.
  assert.strictEqual([...result][0], result.labelsByElementId().scope);
  assert.strictEqual([...result][16], result.labelsByElementId().annex_b);
  // A structurally identical but freshly built tree matches no label:
  // the gem keys by element identity, not by id.
  assert.strictEqual(result.labelFor(loadTree("golden-tree.json")), null);
});

test("Element: addChild returns the child and iteration walks depth-first", () => {
  const root = new Element({
    type: "document",
    id: "root",
    definition: "the container",
  });
  const a = root.addChild(new Element({ type: "clause", id: "a" }));
  const b = root.addChild(new Element({ type: "clause", id: "b" }));
  const a1 = a.addChild(new Element({ type: "subclause", id: "a1" }));

  assert.strictEqual(root.definition, "the container");
  assert.strictEqual(root.addChild(new Element({ type: "note", id: "n" }))?.id, "n");
  assert.deepStrictEqual(
    [...root].map((element) => element.id),
    ["root", "a", "a1", "b", "n"],
  );
  assert.strictEqual([...root][2], a1);
  assert.deepStrictEqual([...b].map((element) => element.id), ["b"]);

  // Iterating the golden tree visits every element exactly once, in
  // document order: the 17 labeled elements plus the unlabeled root.
  const tree = loadTree("golden-tree.json");
  const visited = [...tree].map((element) => element.id);
  assert.strictEqual(visited[0], "doc");
  assert.strictEqual(visited.length, 18);
  assert.deepStrictEqual(
    [...new Set(visited)],
    ["doc", "scope", "general", "requirements", "fig_arch", "tab_params",
      "form_load", "list_config", "li_a", "note_single", "compliance",
      "example_1", "annex_a", "annex_a_intro", "fig_a1", "fig_a1_a",
      "tab_a1", "annex_b"],
  );
});

test("Engine accepts a Resolver and Element.labelContext aliases context", () => {
  const profile = loadVectorProfile("iso_iec_label_style.yaml");
  const resolver = new Resolver(profile);
  const engine = new Engine(resolver);
  assert.strictEqual(engine.resolved, resolver);
  const element = new Element({
    type: "clause",
    id: "c1",
    labelContext: "ClauseContext",
  });
  assert.strictEqual(element.context, "ClauseContext");
  assert.strictEqual(element.labelContext, "ClauseContext");
  element.labelContext = null;
  assert.strictEqual(element.context, null);
});

// The JSON-LD projection of the label manifest
// (kaleidl-label-manifest-jsonld/1, kaleidl/kaleidl-ts#155): fixed
// envelope and fixed key order, in the manifest's own order and rules.
test("Result.manifestJsonLd projects the golden-tree manifest as JSON-LD", () => {
  const { result } = goldenResult();
  const manifest = result.manifest();
  const jsonld = result.manifestJsonLd();
  assert.deepStrictEqual(Object.keys(jsonld), ["@context", "@type", "schema", "labels"]);
  assert.deepStrictEqual(Object.keys(jsonld["@context"]), ["@vocab", "labels"]);
  assert.deepStrictEqual(jsonld["@context"], {
    "@vocab": "https://www.kaleidl.org/ns#",
    labels: { "@container": "@list" },
  });
  assert.strictEqual(jsonld["@type"], "LabelManifest");
  assert.strictEqual(jsonld.schema, "kaleidl-label-manifest-jsonld/1");
  assert.strictEqual(jsonld.labels.length, Object.keys(manifest).length);
  assert.deepStrictEqual(
    jsonld.labels.map((entry) => entry.element),
    Object.keys(manifest),
    "the entries follow the manifest's order",
  );
  for (const entry of jsonld.labels) {
    assert.deepStrictEqual(Object.keys(entry), [
      "@type",
      "element",
      "assignment",
      "reference",
      "hierarchical",
      "sequence_value",
      "position",
      "labeller_id",
      "anchor",
    ]);
    assert.strictEqual(entry["@type"], "ElementLabel");
    assert.deepStrictEqual(entry, {
      "@type": "ElementLabel",
      element: entry.element,
      ...manifest[entry.element],
    });
    // The golden profile declares no anchor on any labeller, and the
    // member is still present, null.
    assert.strictEqual(entry.anchor, null, entry.element);
  }
  assert.deepStrictEqual(jsonld.labels[0], {
    "@type": "ElementLabel",
    element: "scope",
    assignment: "1",
    reference: "Clause 1",
    hierarchical: "1",
    sequence_value: "1",
    position: 1,
    labeller_id: "clause_labeller",
    anchor: null,
  });
  // The text form is the same envelope: pretty JSON, newline-terminated.
  const text = result.manifestJsonLdJson();
  assert.ok(text.endsWith("\n"));
  assert.strictEqual(text, JSON.stringify(jsonld, null, 2) + "\n");
  assert.deepStrictEqual(JSON.parse(text), jsonld);
});

test("an empty Result still emits the JSON-LD envelope with labels: []", () => {
  const empty = new Result();
  assert.deepStrictEqual(empty.manifestJsonLd(), {
    "@context": {
      "@vocab": "https://www.kaleidl.org/ns#",
      labels: { "@container": "@list" },
    },
    "@type": "LabelManifest",
    schema: "kaleidl-label-manifest-jsonld/1",
    labels: [],
  });
  assert.strictEqual(
    empty.manifestJsonLdJson(),
    JSON.stringify(empty.manifestJsonLd(), null, 2) + "\n",
  );
  assert.ok(empty.manifestJsonLdJson().includes('"labels": []'));
});

test("Result.manifestJsonLd carries anchors and keeps the manifest's id rules", () => {
  // The anchors tree: some elements carry an anchor, others null.
  const anchorsTree = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "documents", "anchors-tree.json"), "utf-8"),
  );
  const build = (node: any): Element =>
    new Element({
      type: node.type,
      id: node.id,
      context: node.context,
      target: node.target,
      children: (node.children ?? []).map(build),
    });
  const profile = loadVectorProfile("anchors_label_style.yaml");
  const result = new Engine(profile).label(build(anchorsTree.root)).result;
  const manifest = result.manifest();
  const jsonld = result.manifestJsonLd();
  assert.deepStrictEqual(jsonld.labels, [
    ...Object.entries(manifest).map(([element, entry]) => ({
      "@type": "ElementLabel",
      element,
      ...entry,
    })),
  ]);
  const byElement = new Map(jsonld.labels.map((entry) => [entry.element, entry]));
  assert.strictEqual(byElement.get("c1")!.anchor, "clause-1");
  assert.strictEqual(byElement.get("s1")!.anchor, null);
  assert.strictEqual(byElement.get("n1")!.anchor, "note-1");
  assert.strictEqual(byElement.get("n3")!.anchor, "note-1-2");
  assert.strictEqual(byElement.get("r1")!.anchor, "ref-2");
  // The expected manifest fixture projects to the same records.
  const expected = loadExpected("anchors-tree-manifest.json");
  for (const entry of jsonld.labels) {
    assert.deepStrictEqual(entry, {
      "@type": "ElementLabel",
      element: entry.element,
      ...expected[entry.element],
    });
  }

  // Elements without an id are omitted; a repeated id keeps its first
  // position and takes the last label.
  const repeated = new Result();
  repeated.add({ value: "1", reference: "Clause 1" }, new Element({ type: "clause", id: "a" }));
  repeated.add({ value: "X", reference: "X" }, new Element({ type: "clause" }));
  repeated.add(
    { value: "2", reference: "Clause 2", position: 2 },
    new Element({ type: "clause", id: "a" }),
  );
  assert.deepStrictEqual(repeated.manifestJsonLd().labels, [
    {
      "@type": "ElementLabel",
      element: "a",
      assignment: "2",
      reference: "Clause 2",
      hierarchical: null,
      sequence_value: null,
      position: 2,
      labeller_id: null,
      anchor: null,
    },
  ]);
});
