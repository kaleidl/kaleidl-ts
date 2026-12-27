/**
 * Profile lint (kaleidl/kaleidl-rs#101): the TypeScript lint mirrors the
 * core's — every vector profile lints without an error, and each check
 * fires on the shape it is about.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { lint, loadProfile } from "../src/index.js";
import { loadLmlFile } from "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

const SMELLY = `
schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Lint style"
    contexts: [ref: DocContext]
    labellers: ["id:clause_labeller"]
- name: DocContext
  type: LabelContext
  properties: { name: doc }
- name: EmptyContext
  type: LabelContext
  properties: { name: empty }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
- name: other_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: subclause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
- name: dead_labeller
  type: Labeller
  properties: { id: dead, context: {ref: DocContext}, type: figure }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: DecimalNumericSequence
  type: NumericSequence
  properties: { format: decimal }
`;

function codesFor(findings: ReturnType<typeof lint>, instance: string): string[] {
  return findings.filter((finding) => finding.instance === instance).map((finding) => finding.code);
}

test("every vector YAML profile lints without an error", () => {
  const dir = path.join(VECTORS, "profiles");
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".yaml"));
  assert.ok(files.length > 10);
  for (const file of files) {
    const profile = loadProfile(fs.readFileSync(path.join(dir, file), "utf8"));
    const errors = lint(profile).filter((finding) => finding.severity === "error");
    assert.deepEqual(errors, [], file);
  }
});

test("the ISO/IEC LML profile lints like its YAML realization", async () => {
  const profile = await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"));
  const findings = lint(profile);
  assert.deepEqual(findings.filter((f) => f.severity === "error"), []);
  assert.deepEqual(findings.filter((f) => f.code === "unreachable_instance"), []);
});

test("each check names its instance and the errors sort first", () => {
  const findings = lint(loadProfile(SMELLY));
  assert.equal(findings[0].severity, "error");
  assert.deepEqual(codesFor(findings, "dead_labeller"), [
    "labeller_without_template",
    "unreachable_instance",
  ]);
  assert.deepEqual(codesFor(findings, "EmptyContext"), [
    "context_without_labeller",
    "unreachable_instance",
  ]);
  assert.deepEqual(codesFor(findings, "other_labeller"), [
    "duplicate_labeller_id",
    "unreachable_instance",
  ]);
  assert.deepEqual(codesFor(findings, "DecimalNumericSequence"), ["sequence_shadows_builtin"]);
  assert.deepEqual(codesFor(findings, "clause_labeller"), []);
  assert.deepEqual(codesFor(findings, "ClauseTemplate"), []);
});

test("a profile without a style reports nothing as dead", () => {
  const findings = lint(
    loadProfile(`
schema: mn112/1
instances:
- name: DocContext
  type: LabelContext
  properties: { name: doc }
`),
  );
  assert.deepEqual(
    findings.filter((finding) => finding.code === "unreachable_instance"),
    [],
  );
});
