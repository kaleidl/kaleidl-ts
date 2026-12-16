/**
 * Parity fixes from the testsuite API audit (docs/api-parity.md):
 *
 * * the `element_count_*` condition family evaluates generally
 *   (lib/kaleidl/label_context_condition.rb) and an unknown condition
 *   type raises the common base error instead of returning false;
 * * `loadProfile(path)` in the Node entry dispatches the realization on
 *   the extension (`.yaml` / `.yml` → YAML, anything else → LML),
 *   mirroring Kaleidl.load_profile / ProfileLoader.load_file;
 * * ParseError / ResolutionError / SequenceExhaustedError share the
 *   common KaleidlError base (lib/kaleidl/errors.rb).
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  Engine,
  KaleidlError,
  ParseError,
  ResolutionError,
  loadProfile as loadProfileText,
  Element,
  type Profile,
} from "../src/index.js";
import { loadProfile as loadProfilePath } from "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    children: (node.children ?? []).map(build),
  });
}

function documentTree(name: string): Element {
  return build(
    JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", name), "utf-8")).root,
  );
}

function expectedLabels(name: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(VECTORS, "expected", name), "utf-8"));
}

function labelMap(profile: Profile, tree: Element): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [id, label] of new Engine(profile).label(tree).labels) {
    out[id] = { assignment: label.value, reference: label.reference };
  }
  return out;
}

// A real profile: one condition-guarded template, then the first
// unconditional template as the fallback (the gem's template ranking).
function conditionalProfile(conditionType: string, threshold: number): Profile {
  return loadProfileText(
    [
      "schema: mn112/1",
      "instances:",
      "- name: CondTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "COND %n"',
      "    condition:",
      `      type: ${JSON.stringify(conditionType)}`,
      `      threshold: ${threshold}`,
      "- name: FallbackTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "FALLBACK"',
      "- name: DocumentContext",
      "  type: LabelContext",
      "  properties:",
      '    name: "document"',
      "- name: NoteLabeller",
      "  type: Labeller",
      "  properties:",
      '    id: "note_labeller"',
      "    sequence: {ref: DecimalNumericSequence}",
      "    context: {ref: DocumentContext}",
      '    type: "note"',
      "    template:",
      "    - {ref: CondTemplate}",
      "    - {ref: FallbackTemplate}",
    ].join("\n"),
  );
}

function notesTree(count: number): Element {
  return new Element({
    type: "document",
    id: "doc",
    context: "DocumentContext",
    children: Array.from(
      { length: count },
      (_, i) => new Element({ type: "note", id: `n${i + 1}` }),
    ),
  });
}

function assignments(profile: Profile, count: number): (string | undefined)[] {
  const labels = new Engine(profile).label(notesTree(count)).labels;
  return Array.from({ length: count }, (_, i) => labels.get(`n${i + 1}`)?.value);
}

test("element_count_gt / eq / lt threshold semantics match the gem", () => {
  const gt = conditionalProfile("element_count_gt", 1);
  assert.deepStrictEqual(assignments(gt, 1), ["FALLBACK"]);
  assert.deepStrictEqual(assignments(gt, 2), ["COND 1", "COND 2"]);
  assert.deepStrictEqual(assignments(gt, 3), ["COND 1", "COND 2", "COND 3"]);

  const eq = conditionalProfile("element_count_eq", 2);
  assert.deepStrictEqual(assignments(eq, 1), ["FALLBACK"]);
  assert.deepStrictEqual(assignments(eq, 2), ["COND 1", "COND 2"]);
  assert.deepStrictEqual(assignments(eq, 3), ["FALLBACK", "FALLBACK", "FALLBACK"]);

  const lt = conditionalProfile("element_count_lt", 2);
  assert.deepStrictEqual(assignments(lt, 1), ["COND 1"]);
  assert.deepStrictEqual(assignments(lt, 2), ["FALLBACK", "FALLBACK"]);
  assert.deepStrictEqual(assignments(lt, 3), ["FALLBACK", "FALLBACK", "FALLBACK"]);
});

test("the first condition that holds wins when conditions overlap", () => {
  const profile = loadProfileText(
    [
      "schema: mn112/1",
      "instances:",
      "- name: GtTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "GT %n"',
      "    condition: {type: element_count_gt, threshold: 1}",
      "- name: EqTemplate",
      "  type: LabelTemplate",
      "  properties:",
      '    pattern: "EQ %n"',
      "    condition: {type: element_count_eq, threshold: 2}",
      "- name: DocumentContext",
      "  type: LabelContext",
      "  properties:",
      '    name: "document"',
      "- name: NoteLabeller",
      "  type: Labeller",
      "  properties:",
      '    id: "note_labeller"',
      "    sequence: {ref: DecimalNumericSequence}",
      "    context: {ref: DocumentContext}",
      '    type: "note"',
      "    template:",
      "    - {ref: GtTemplate}",
      "    - {ref: EqTemplate}",
    ].join("\n"),
  );
  // At count 2 both conditions hold; the earlier GT template wins.
  assert.deepStrictEqual(assignments(profile, 2), ["GT 1", "GT 2"]);
});

test("an unknown condition type raises the common base error, never false", () => {
  const profile = conditionalProfile("element_count_ge", 1);
  assert.throws(
    () => new Engine(profile).label(notesTree(1)),
    (err: unknown) =>
      err instanceof KaleidlError &&
      !(err instanceof ParseError) &&
      !(err instanceof ResolutionError) &&
      (err as Error).message ===
        'unknown label context condition type: "element_count_ge"',
  );
});

test("loadProfile dispatches .yaml to the YAML realization", async () => {
  const profile = await loadProfilePath(
    path.join(VECTORS, "profiles", "vocab-label-style.yaml"),
  );
  assert.deepStrictEqual(
    labelMap(profile, documentTree("vocab-tree.json")),
    expectedLabels("vocab-tree-labels.json"),
  );
});

test("loadProfile dispatches .lml to the LML realization", async () => {
  const profile = await loadProfilePath(
    path.join(VECTORS, "profiles", "iso_iec_label_style.lml"),
  );
  assert.deepStrictEqual(
    labelMap(profile, documentTree("multi-annex-tree.json")),
    expectedLabels("multi-annex-tree-labels.json"),
  );
});

test("loadProfile lowercases the extension: .YML is YAML, anything else is LML", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-dispatch-"));
  try {
    const yamlText = fs.readFileSync(
      path.join(VECTORS, "profiles", "vocab-label-style.yaml"),
      "utf-8",
    );
    const ymlPath = path.join(dir, "profile.YML");
    fs.writeFileSync(ymlPath, yamlText);
    assert.deepStrictEqual(
      labelMap(await loadProfilePath(ymlPath), documentTree("vocab-tree.json")),
      expectedLabels("vocab-tree-labels.json"),
    );

    const lmlText = fs.readFileSync(
      path.join(VECTORS, "profiles", "iso_iec_label_style.lml"),
      "utf-8",
    );
    const unknownExtPath = path.join(dir, "profile.txt");
    fs.writeFileSync(unknownExtPath, lmlText);
    assert.deepStrictEqual(
      labelMap(await loadProfilePath(unknownExtPath), documentTree("multi-annex-tree.json")),
      expectedLabels("multi-annex-tree-labels.json"),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the error taxonomy has a common base and a ParseError for profile shapes", () => {
  assert.throws(() => loadProfileText("not-a-profile"), ParseError);
  assert.ok(new ParseError("x") instanceof KaleidlError);
  assert.ok(new ResolutionError("x") instanceof KaleidlError);
  assert.ok(new KaleidlError("x") instanceof Error);
});
