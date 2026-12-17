/**
 * The i18n/l10n state of the art of MN 112 labeling: select
 * expressions in label catalog values, and the national standards
 * character sequences.
 *
 * * A catalog value is a Fluent message pattern. `{ $var -> [key]
 *   pattern *[default] pattern }` selects the variant whose key is an
 *   exact match on the bound variable's value and falls back to the `*`
 *   default: the French ordinal, whose first position is `1er` and
 *   every other `<n>e`. A placeable closes at its own brace, so a
 *   variant pattern may hold further placeables, message references and
 *   selectors of its own.
 * * The default registry carries the two Japanese kana syllabaries —
 *   the iroha (47 characters) and the gojūon (46) — the 14-character
 *   Hangul sequence (가, 나, 다 … 하) and the 28-letter Arabic abjad, a
 *   right-to-left sequence.
 *
 * Mirror of the core's tests/i18n_l10n_sota.rs, over the same
 * positions and the same catalog values.
 */
import { test } from "node:test";
import assert from "node:assert";
import {
  BUILTIN_SEQUENCE_SPECS,
  Element,
  Engine,
  ResolutionError,
  loadProfile,
  lookupSequence,
  ref,
  render,
  resolveMessage,
  valueFor,
  type Profile,
} from "../src/index.js";
import "../src/node.js";

// The French ordinal: 1er, 2e, 3e … — the first position takes the
// `-er` suffix, every other one a bare `e`.
const FR_ORDINAL = "{ $n -> [1] 1er *[other] { $n }e }";

const FRENCH: Record<string, string> = { fr_ordinal: FR_ORDINAL };

test("a select expression matches its key exactly and otherwise takes the default", () => {
  // Through the catalog, as a label template's {fr_ordinal} reaches it.
  assert.strictEqual(resolveMessage("{fr_ordinal}", { n: "1", labels: FRENCH }), "1er");
  assert.strictEqual(resolveMessage("{fr_ordinal}", { n: "2", labels: FRENCH }), "2e");
  // An exact match on the text, not on the number: 11 is not 1.
  assert.strictEqual(resolveMessage("{fr_ordinal}", { n: "11", labels: FRENCH }), "11e");
  // And as the pattern itself.
  assert.strictEqual(resolveMessage(FR_ORDINAL, { n: "1" }), "1er");
  assert.strictEqual(resolveMessage(FR_ORDINAL, { n: "2" }), "2e");
});

test("a variant pattern holds placeables, references and selectors of its own", () => {
  // Several keyed variants: the one whose key matches wins.
  const ranked = "{ $n -> [1] premier [2] second *[other] { $n }e }";
  assert.strictEqual(resolveMessage(ranked, { n: "2" }), "second");
  assert.strictEqual(resolveMessage(ranked, { n: "3" }), "3e");
  // The `*` marks the default whatever key it carries.
  const starred = "{ $n -> [1] un *[2] deux }";
  assert.strictEqual(resolveMessage(starred, { n: "2" }), "deux");
  assert.strictEqual(resolveMessage(starred, { n: "9" }), "deux");

  // A selector inside the default variant's pattern: the outer placeable
  // closes at its own brace, past the inner one's brackets and braces.
  const nested =
    "{ $n -> [1] 1er *[other] { $pn -> [1] { $n }er *[other] { $n }e } }";
  assert.strictEqual(resolveMessage(nested, { n: "x", pn: "1" }), "xer");
  assert.strictEqual(resolveMessage(nested, { n: "x", pn: "9" }), "xe");
  assert.strictEqual(resolveMessage(nested, { n: "1", pn: "9" }), "1er");

  // A message reference inside a variant pattern resolves in the catalog.
  const referenced = "{ $n -> [1] {note} *[other] { $n }e }";
  assert.strictEqual(resolveMessage(referenced, { n: "1" }), "NOTE");
  assert.strictEqual(resolveMessage(referenced, { n: "2" }), "2e");

  // Text around a selector is kept.
  assert.strictEqual(resolveMessage(`Article ${FR_ORDINAL}`, { n: "4" }), "Article 4e");
});

test("a referenced message keeps the catalog locale for its plural selectors", () => {
  // The selector lives in a message the entry reaches through a
  // reference: the bundle locale must survive the reference.
  const labels: Record<string, string> = {
    _locale: "ru",
    subclause_term: "{ $n -> [one] Punkt [few] Punkte *[many] Punkten }",
    subclause: "{subclause_term} { $n }",
  };
  assert.strictEqual(resolveMessage("{subclause}", { n: "2", labels }), "Punkte 2");
});

test("an unbound variable selects on the empty string", () => {
  // No `n` bound: neither `[1]` nor `[2]` matches, so the default is
  // taken and its own `{ $n }` renders empty.
  const pattern = "{ $n -> [1] un [2] deux *[other] { $n }e }";
  assert.strictEqual(resolveMessage(pattern, {}), "e");
  assert.strictEqual(resolveMessage(pattern, { n: "" }), "e");
});

test("a malformed select expression raises a resolution error", () => {
  const message = (pattern: string, bindings: Record<string, any> = {}) =>
    () => resolveMessage(pattern, bindings);

  // rhoella parses the pattern: every malformed shape — no default
  // variant, a non-$ selector target, an unclosed key — is junk, and
  // the catalog contract raises it as a profile parse error (MN 112
  // "Error reporting").
  for (const pattern of [
    "{ $n -> [1] un [2] deux }",
    "{ n -> [1] un }",
    "{ $n -> un }",
    "{ $n -> [1 un }",
  ]) {
    assert.throws(
      message(pattern, { n: "1" }),
      (err: unknown) =>
        err instanceof ResolutionError &&
        err.message === "catalog parse failed: malformed Fluent pattern",
    );
  }
});

test("an unclosed brace is a profile parse error, not literal text", () => {
  // rhoella's parse classifies the unclosed placeable as junk; the
  // catalog contract raises it rather than leaking a broken pattern
  // into a published label.
  for (const pattern of ["5 { $n -> [1", "1er {"]) {
    assert.throws(
      () => resolveMessage(pattern, { n: "1" }),
      (err: unknown) =>
        err instanceof ResolutionError &&
        err.message === "catalog parse failed: malformed Fluent pattern",
    );
  }
});

test("a catalog cycle reached through a selector raises a resolution error", () => {
  // The variant's message reference leads back to the selector itself:
  // the reference graph closes, and the catalog contract raises it.
  const cycle = "{ $n -> [x] {self_ref} *[other] ok }";
  assert.throws(
    () => resolveMessage(cycle, { n: "x", labels: { self_ref: cycle } }),
    (err: unknown) =>
      err instanceof ResolutionError &&
      err.message === "cyclic catalog message reference: self_ref",
  );
});

test("a label template renders the French ordinal through the renderer", () => {
  assert.strictEqual(render("{fr_ordinal}", { n: "1", labels: FRENCH }), "1er");
  assert.strictEqual(render("{fr_ordinal}", { n: "2", labels: FRENCH }), "2e");
  // Internal binding keys (`labels`, `pattern`) are not Fluent variables:
  // `{ $labels }` must render its sigil literal, never `[object Object]`.
  assert.strictEqual(
    render("{leak}", { n: "1", pattern: "p", labels: { leak: "{ $labels } / { $pattern }" } }),
    "{$labels} / {$pattern}",
  );
});

// A minimal profile: one labeller over the given sequence, bound to the
// document context so that every item it labels takes the next position
// of one counter.
function sequenceProfile(sequence: string): Profile {
  return loadProfile(
    [
      "schema: mn112/1",
      "instances:",
      "- name: DocumentContext",
      "  type: LabelContext",
      "  properties:",
      '    name: "document"',
      "- name: ItemLabelTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "%n"',
      "- name: ItemLabeller",
      "  type: Labeller",
      "  properties:",
      '    id: "item_labeller"',
      `    sequence: {ref: ${sequence}}`,
      "    context: {ref: DocumentContext}",
      '    type: "item"',
      "    template: {ref: ItemLabelTemplate}",
    ].join("\n"),
  );
}

// The local labels of `count` consecutive items — children of the
// document, in its context — labeled by a profile that sequences them
// with the given built-in.
function labeledValues(sequence: string, count: number): string[] {
  const root = new Element({ type: "document", id: "doc", context: "DocumentContext" });
  for (let position = 1; position <= count; position += 1) {
    root.addChild(new Element({ type: "item", id: `item${position}` }));
  }
  const labels = new Engine(sequenceProfile(sequence)).label(root).result
    .labelsByElementId();
  return Array.from({ length: count }, (_, k) => labels[`item${k + 1}`].value);
}

test("the French ordinal labels a document's clauses in sequence", () => {
  const profile = loadProfile(
    [
      "schema: mn112/1",
      "instances:",
      "- name: DocumentContext",
      "  type: LabelContext",
      "  properties:",
      '    name: "document"',
      "- name: ClauseContext",
      "  type: LabelContext",
      "  properties:",
      '    name: "clause"',
      "    parent: {ref: DocumentContext}",
      "- name: ClauseLabelTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "{fr_ordinal}"',
      "- name: ClauseGlobalLabelTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "{clause} {fr_ordinal}"',
      "- name: ClauseLabeller",
      "  type: Labeller",
      "  properties:",
      '    id: "clause_labeller"',
      "    sequence: {ref: DecimalNumericSequence}",
      "    context: {ref: DocumentContext}",
      '    type: "clause"',
      "    template: {ref: ClauseLabelTemplate}",
      "    global_template: {ref: ClauseGlobalLabelTemplate}",
    ].join("\n"),
  );
  const root = new Element({ type: "document", id: "doc", context: "DocumentContext" });
  for (const id of ["c1", "c2", "c3"]) {
    root.addChild(new Element({ type: "clause", id, context: "ClauseContext" }));
  }
  const labels = new Engine(profile, FRENCH).label(root).result.labelsByElementId();
  const of = (field: "value" | "reference") =>
    ["c1", "c2", "c3"].map((id) => labels[id][field]);
  // The sequence value is the ordinal; the term word precedes it in the
  // global form only.
  assert.deepStrictEqual(of("value"), ["1er", "2e", "3e"]);
  assert.deepStrictEqual(of("reference"), ["Clause 1er", "Clause 2e", "Clause 3e"]);
});

// Each built-in with the positions the core asserts: the head of the
// alphabet, then its last character.
const NATIONAL: [string, number, [number, string][]][] = [
  ["KatakanaIrohaCharacterSequence", 47, [[1, "イ"], [2, "ロ"], [3, "ハ"], [47, "ス"]]],
  ["KatakanaCharacterSequence", 46, [[1, "ア"], [2, "イ"], [46, "ン"]]],
  ["HangulCharacterSequence", 14, [[1, "가"], [2, "나"], [3, "다"], [14, "하"]]],
  ["ArabicAbjadCharacterSequence", 28, [[1, "أ"], [2, "ب"], [3, "ج"], [28, "غ"]]],
];

test("the four national standards character sequences are in the registry", () => {
  for (const [name, size, positions] of NATIONAL) {
    assert.ok(name in BUILTIN_SEQUENCE_SPECS, `${name} is registered`);
    const sequence = lookupSequence(name);
    assert.ok(sequence, `${name} resolves`);
    assert.strictEqual(sequence.type, "CharacterSequence", `${name} is a character sequence`);
    assert.strictEqual(sequence.properties.characters.length, size, `${name} holds ${size} characters`);
    assert.strictEqual(sequence.properties.expansion_rule, "prepend_prefix");
    for (const [position, expected] of positions) {
      assert.strictEqual(valueFor(sequence, position), expected, `${name} at ${position}`);
    }
  }
  // The abjad runs right to left; the other three do not declare a
  // direction.
  assert.strictEqual(ref(lookupSequence("ArabicAbjadCharacterSequence")!, "char_direction"), "rtl");
  for (const name of NATIONAL.slice(0, 3).map(([name]) => name)) {
    assert.strictEqual(ref(lookupSequence(name)!, "char_direction"), "");
  }
});

test("a profile sequences its labels with the national standards characters", () => {
  // The first positions as a profile renders them, then — the Hangul
  // alphabet being 14 characters — the alphabet repeated behind its own
  // first character once it is exhausted (prepend_prefix: the alphabet
  // doubles as its prefix set).
  assert.deepStrictEqual(labeledValues("KatakanaIrohaCharacterSequence", 3), ["イ", "ロ", "ハ"]);
  assert.deepStrictEqual(labeledValues("KatakanaCharacterSequence", 3), ["ア", "イ", "ウ"]);
  assert.deepStrictEqual(labeledValues("HangulCharacterSequence", 16), [
    "가", "나", "다", "라", "마", "바", "사", "아",
    "자", "차", "카", "타", "파", "하", "가가", "가나",
  ]);
  assert.deepStrictEqual(labeledValues("ArabicAbjadCharacterSequence", 3), ["أ", "ب", "ج"]);
});
