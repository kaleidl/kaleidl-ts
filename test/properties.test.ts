/**
 * Property-based tests over the engine (kaleidl/kaleidl-ts#191,
 * fast-check): the invariants the core's fuzz targets hold
 * (kaleidl-rs/fuzz/fuzz_targets/{lml,yaml,label}.rs) stated over the
 * TypeScript surface.
 *
 * * canonical LML round-trips generated profiles: profileToLml ->
 *   loadLml keeps the instance data and is a fixed point;
 * * arbitrary profile and document strings never escape as untyped
 *   errors — loadProfile, loadProfileCompiled and loadLml reject with
 *   KaleidlError, and the document builders reject with ParseError;
 * * labeling is deterministic: the same profile and content tree
 *   always yield the same labels and manifest;
 * * decimal sequences strictly increase with position, both through
 *   valueFor and through the engine's sibling numbering.
 *
 * Every property is bounded (numRuns) and seeded so the suite stays
 * fast and reproducible.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as fc from "fast-check";
import {
  Element,
  Engine,
  KaleidlError,
  ParseError,
  Profile,
  loadProfile,
  loadProfileCompiled,
  profileToCompiled,
  profileToLml,
  valueFor,
  type Instance,
} from "../src/index.js";
import { loadLml } from "../src/node.js";
import { buildElement, documentRoot } from "../src/document.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");
const ISO_PROFILE = path.join(VECTORS, "profiles", "iso_iec_label_style.yaml");

/* The LML round-trip generator. Instance and attribute names are safe
   identifiers, strings draw on printable ASCII (including the quote and
   backslash the writer escapes), numbers are integers, references point
   at a declared instance or a built-in sequence, arrays are non-empty
   and blocks are nested blocks — the value grammar the `ladl` artifact
   parses back. Line breaks and tabs are excluded: the writer escapes
   them as `\n`/`\t` and the parser's unescape yields "n"/"t". */
const STRING_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 -_./:@%#{}(),;=+*!?[]'\"\\";
const SAFE_STRING = fc
  .array(fc.constantFrom(...Array.from(STRING_CHARS)), { minLength: 0, maxLength: 12 })
  .map((chars) => chars.join(""));
const SAFE_KEY = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789_"), { maxLength: 6 })
  .map((chars) => `p_${chars.join("")}`);
const SAFE_INT = fc.integer({ min: -9999, max: 9999 });
const INSTANCE_TYPES = [
  "LabelStyle",
  "LabelContext",
  "Labeller",
  "LabelTemplate",
  "NumericSequence",
  "CharacterSequence",
  "ContentElement",
  "Label",
];
const BUILTIN_REFERENCES = [
  "DecimalNumericSequence",
  "AlphaLowerNumericSequence",
  "AlphaUpperNumericSequence",
  "RomanUpperNumericSequence",
];

function profileArbitrary(): fc.Arbitrary<Profile> {
  return fc.integer({ min: 0, max: 5 }).chain((count) => {
    const names = Array.from({ length: count }, (_, index) => `I${index}`);
    const ref = fc
      .constantFrom(...names, ...BUILTIN_REFERENCES)
      .map((target) => ({ ref: target }));
    const scalar = fc.oneof(SAFE_STRING, SAFE_INT);
    const array = fc.array(fc.oneof(scalar, ref), { minLength: 1, maxLength: 3 });
    const block = fc.dictionary(SAFE_KEY, fc.oneof(scalar, ref), {
      maxKeys: 3,
      noNullPrototype: true,
    });
    const value = fc.oneof(scalar, ref, array, block);
    const properties = fc.dictionary(SAFE_KEY, value, {
      maxKeys: 4,
      noNullPrototype: true,
    });
    const instance = fc.record({
      type: fc.constantFrom(...INSTANCE_TYPES),
      properties,
    });
    return fc.array(instance, { minLength: count, maxLength: count }).map((items) => {
      const instances: Record<string, Instance> = {};
      items.forEach((item, index) => {
        instances[names[index]] = {
          name: names[index],
          type: item.type,
          properties: item.properties,
        };
      });
      return new Profile(instances);
    });
  });
}

test("canonical LML round-trips generated profile instance data", async () => {
  await fc.assert(
    fc.property(profileArbitrary(), async (profile) => {
      const lml = profileToLml(profile);
      assert.strictEqual(profileToLml(profile), lml, "serialization is deterministic");
      const reparsed = await loadLml(lml);
      assert.deepStrictEqual(reparsed.instances, profile.instances);
      assert.strictEqual(profileToLml(reparsed), lml, "canonical LML is a fixed point");
    }),
    { numRuns: 40, seed: 191 },
  );
});

test("profile loaders refuse arbitrary strings only with KaleidlError", async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 120 }), (text) => {
      let profile: Profile | null = null;
      try {
        profile = loadProfile(text);
      } catch (error) {
        assert.ok(error instanceof KaleidlError, `loadProfile threw ${String(error)}`);
      }
      if (profile !== null) {
        const restored = loadProfileCompiled(profileToCompiled(profile));
        assert.deepStrictEqual(restored, profile);
      }
      let compiled: Profile | null = null;
      try {
        compiled = loadProfileCompiled(text);
      } catch (error) {
        assert.ok(error instanceof KaleidlError, `loadProfileCompiled threw ${String(error)}`);
      }
      if (compiled !== null) assert.ok(compiled instanceof Profile);
    }),
    { numRuns: 150, seed: 191 },
  );
});

test("loadLml refuses arbitrary strings with a typed error", async () => {
  await fc.assert(
    fc.property(fc.string({ maxLength: 100 }), async (text) => {
      try {
        const profile = await loadLml(text);
        assert.ok(profile instanceof Profile);
      } catch (error) {
        assert.ok(error instanceof KaleidlError, `loadLml rejected with ${String(error)}`);
      }
    }),
    { numRuns: 60, seed: 191 },
  );
});

test("document builders refuse arbitrary JSON documents only with ParseError", async () => {
  await fc.assert(
    fc.property(fc.jsonValue(), (value) => {
      const text = JSON.stringify(value);
      let element: Element | null = null;
      try {
        element = buildElement(documentRoot(JSON.parse(text)));
      } catch (error) {
        assert.ok(error instanceof ParseError, `document builder threw ${String(error)}`);
      }
      if (element !== null) assert.ok(element instanceof Element);
    }),
    { numRuns: 100, seed: 191 },
  );
});

/* Content-tree generator over the ISO/IEC profile's model: each element
   type only gets children whose labellers chain through the parent
   labellers (clause -> subclause, annex -> clause, figure -> subfigure,
   list -> list items), and contexts are declared where the golden tree
   declares them. */
interface NodeSpec {
  type: string;
  children: NodeSpec[];
}

const CHILDREN: Record<string, string[]> = {
  document: ["clause", "annex", "figure", "table", "formula", "footnote"],
  clause: ["subclause", "figure", "table", "formula", "list", "note", "example"],
  subclause: ["subclause", "note", "example"],
  annex: ["clause", "figure", "table", "formula"],
  list: ["list_item_unordered", "list_item_ordered_level1"],
  list_item_ordered_level1: ["list_item_ordered_level2"],
  list_item_ordered_level2: ["list_item_ordered_level3"],
  list_item_ordered_level3: ["list_item_ordered_level4"],
  figure: ["subfigure", "note"],
  table: ["note"],
};

function contextFor(type: string, parentContext: string | null): string | null {
  if (type === "document") return "DocumentContext";
  if (type === "annex") return "AnnexContext";
  if (type === "list") return "ListContext";
  if (type === "clause" || type === "subclause") {
    return parentContext === "AnnexContext" || parentContext === "AnnexClauseContext"
      ? "AnnexClauseContext"
      : "ClauseContext";
  }
  return null;
}

function nodeArbitrary(
  type: string,
  inheritedContext: string | null,
  depth: number,
): fc.Arbitrary<NodeSpec> {
  const effectiveContext = contextFor(type, inheritedContext) ?? inheritedContext;
  const childTypes = depth > 0 ? CHILDREN[type] ?? [] : [];
  const children =
    childTypes.length === 0
      ? fc.constant([] as NodeSpec[])
      : fc.array(
          fc.constantFrom(...childTypes).chain((child) =>
            nodeArbitrary(child, effectiveContext, depth - 1),
          ),
          { maxLength: 2 },
        );
  return children.map((items) => ({ type, children: items }));
}

function treeArbitrary(): fc.Arbitrary<NodeSpec> {
  const rest = fc.array(
    fc
      .constantFrom(...CHILDREN.document)
      .chain((child) => nodeArbitrary(child, "DocumentContext", 2)),
    { maxLength: 2 },
  );
  return fc.tuple(nodeArbitrary("clause", "DocumentContext", 2), rest).map(([clause, others]) => ({
    type: "document",
    children: [clause, ...others],
  }));
}

function buildTree(spec: NodeSpec, parentContext: string | null, next: { value: number }): Element {
  const context = contextFor(spec.type, parentContext);
  const effectiveContext = context ?? parentContext;
  const id = next.value === 0 ? "root" : `e${next.value}`;
  next.value += 1;
  return new Element({
    type: spec.type,
    id,
    context,
    children: spec.children.map((child) => buildTree(child, effectiveContext, next)),
  });
}

function captureLabels(spec: NodeSpec, profile: Profile) {
  const tree = buildTree(spec, null, { value: 0 });
  const engine = new Engine(profile).label(tree);
  const labels: Record<string, unknown> = {};
  for (const [id, label] of Object.entries(engine.result.labelsByElementId())) {
    labels[id] = {
      value: label.value,
      reference: label.reference,
      hierarchical: label.hierarchical,
      sequenceValue: label.sequenceValue,
      position: label.position,
      labellerId: label.labellerId,
      anchor: label.anchor,
    };
  }
  return { labels, manifest: engine.result.manifest() };
}

test("the same profile and content tree always yield identical labels", async () => {
  const profile = loadProfile(fs.readFileSync(ISO_PROFILE, "utf-8"));
  await fc.assert(
    fc.property(treeArbitrary(), (spec) => {
      const first = captureLabels(spec, profile);
      const second = captureLabels(spec, profile);
      assert.ok(Object.keys(first.labels).length > 0, "the generated tree labels something");
      assert.deepStrictEqual(second, first);
    }),
    { numRuns: 40, seed: 191 },
  );
});

test("decimal NumericSequence values strictly increase with position", async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 50 }),
      fc.integer({ min: 1, max: 10 }),
      fc.uniqueArray(fc.integer({ min: 1, max: 100 }), { minLength: 2, maxLength: 10 }),
      (initial, increment, rawPositions) => {
        const positions = [...rawPositions].sort((a, b) => a - b);
        const sequence: Instance = {
          name: "GeneratedDecimal",
          type: "NumericSequence",
          properties: { initial_value: initial, increment, format: "decimal" },
        };
        let previous = -Infinity;
        for (const position of positions) {
          const value = Number(valueFor(sequence, position));
          assert.strictEqual(value, initial + (position - 1) * increment);
          assert.ok(value > previous, `value at position ${position} exceeds its predecessor`);
          previous = value;
        }
      },
    ),
    { numRuns: 100, seed: 191 },
  );
});

test("sibling clauses are numbered monotonically without gaps", async () => {
  const profile = loadProfile(fs.readFileSync(ISO_PROFILE, "utf-8"));
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 12 }), (count) => {
      const root = new Element({
        type: "document",
        id: "root",
        context: "DocumentContext",
        children: Array.from(
          { length: count },
          (_, index) =>
            new Element({ type: "clause", id: `c${index}`, context: "ClauseContext" }),
        ),
      });
      const result = new Engine(profile).label(root).result;
      let previous = 0;
      for (let index = 0; index < count; index += 1) {
        const label = result.labelFor(root.children[index]);
        assert.ok(label, `clause c${index} is labeled`);
        assert.strictEqual(label.position, index + 1);
        assert.strictEqual(label.sequenceValue, String(index + 1));
        assert.strictEqual(label.value, String(index + 1));
        const value = Number(label.sequenceValue);
        assert.ok(value > previous, `sequence value increases at position ${index + 1}`);
        previous = value;
      }
    }),
    { numRuns: 30, seed: 191 },
  );
});
