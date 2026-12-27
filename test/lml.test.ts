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
import { Engine, Element } from "../src/index.js";
import { loadLmlFile } from "../src/node.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const VECTORS = path.join(ROOT, "vectors");

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    children: (node.children ?? []).map(build),
  });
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

// The parslet shape law flattens a single iteration to the bare node
// and an empty repetition to null: one-instance documents, one-element
// blocks and one-item arrays must still map (kaleidl#29 finding).
test("single-instance and single-item LML documents map through the flattening law", async () => {
  const { loadLml } = await import("../src/node.js");
  const { Engine } = await import("../src/index.js");

  const single = await loadLml('instance Only < Labeller {\n  id = "only"\n}');
  assert.deepStrictEqual(single.instances.Only.properties, { id: "only" });

  const quoted = await loadLml('Labeller "Solo" {\n  id = "solo"\n}');
  assert.deepStrictEqual(quoted.instances.Solo.properties, { id: "solo" });

  const profile = await loadLml(
    [
      "instance Style < LabelStyle {",
      "  labellers = [\"id:only\"]",
      "  sequences = [DecimalNumericSequence]",
      "  templates = [OnlyTemplate]",
      "  contexts = [DocContext]",
      "}",
      'instance DocContext < LabelContext {\n  name = "document"\n}',
      'instance OnlyTemplate < LabelTemplate {\n  pattern = "{clause} %n"\n}',
      'instance Only < Labeller {\n  id = "only"\n  sequence = DecimalNumericSequence\n  context = DocContext\n  type = "clause"\n  template = OnlyTemplate\n}',
    ].join("\n"),
  );
  const labels = new Engine(profile)
    .label(new Element({ type: "clause", id: "c1", context: "DocContext" }))
    .labels;
  assert.deepStrictEqual(labels.get("c1")?.value, "Clause 1");
});

test("body isa statements load the same instance type as the header form", async () => {
  const { loadLml } = await import("../src/node.js");

  const header = await loadLml('instance Doc < LabelContext {\n  name = "document"\n}');
  const quoted = await loadLml('instance "Doc" {\n  isa LabelContext;\n  name = "document"\n}');
  const bare = await loadLml('instance Doc {\n  isa LabelContext\n  name = "document"\n}');
  for (const profile of [header, quoted, bare]) {
    assert.equal(profile.instances.Doc.type, "LabelContext");
    assert.deepStrictEqual(profile.instances.Doc.properties, { name: "document" });
  }

  await assert.rejects(
    loadLml('instance "Doc" {\n  name = "document"\n}'),
    /instance needs name and type/,
  );
});

test("negative integers map through the LML loader", async () => {
  const { loadLml } = await import("../src/node.js");
  const profile = await loadLml(
    'instance S < NumericSequence {\n  definition = "descending"\n  increment = -1\n}',
  );
  assert.equal(profile.instances.S.properties.increment, -1);
  const threshold = await loadLml(
    'instance A < Labeller {\n  condition = {\n    type = "element_count_gt"\n    threshold = -2\n  }\n}',
  );
  assert.equal(threshold.instances.A.properties.condition.threshold, -2);
});

test("the definition shorthand is limited to definition", async () => {
  const { loadLml } = await import("../src/node.js");
  await assert.rejects(loadLml('instance A < LabelTemplate {\n  name "x"\n}'));
  const profile = await loadLml('instance A < LabelTemplate {\n  definition = "ordinary"\n}');
  assert.equal(profile.instances.A.properties.definition, "ordinary");
});

test("integer array items map through the LML loader", async () => {
  const { loadLml } = await import("../src/node.js");
  const profile = await loadLml("instance A < LabelStyle {\n  values = [1, -2]\n}");
  assert.deepStrictEqual(profile.instances.A.properties.values, [1, -2]);
});

test("spaced reference tokens map through the LML loader", async () => {
  const { loadLml } = await import("../src/node.js");
  const profile = await loadLml("instance A < Labeller {\n  x = ref : (DecimalNumericSequence)\n}");
  assert.deepStrictEqual(profile.instances.A.properties.x, { ref: "DecimalNumericSequence" });
});

// A document of blank lines is the empty profile, as the reference reads
// it (the core's LML fuzz target found the mapper refusing the parse
// tree's bare whitespace span); the canonical LML of the empty profile
// reads back.
test("a document of blank lines is the empty profile and round-trips", async () => {
  const { loadLml } = await import("../src/node.js");
  const { profileToLml } = await import("../src/index.js");
  for (const text of ["", "\n", "  \n\n"]) {
    const profile = await loadLml(text);
    assert.equal(Object.keys(profile.instances).length, 0, JSON.stringify(text));
  }
  const empty = await loadLml("");
  assert.equal(profileToLml(empty), "\n");
  assert.equal(Object.keys((await loadLml(profileToLml(empty))).instances).length, 0);
});
