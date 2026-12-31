// Pack smoke (ESM): a plain import of the installed tarball's entry
// points (core, node loaders, LSP, SARIF) — no tsx, no strip-types —
// driving one real engine run each (loadProfile + one label;
// loadProfileFile; the LSP server factory).
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PROFILE_YAML = `schema: mn112/1
instances:
- name: SmokeStyle
  type: LabelStyle
  properties:
    name: "Smoke Style"
    labellers:
    - "id:clause_labeller"
    sequences:
    - ref: DecimalNumericSequence
    templates:
    - ref: ClauseLabelTemplate
    contexts:
    - ref: DocumentContext
- name: ClauseLabelTemplate
  type: LabelTemplate
  properties:
    pattern: "{clause} %n"
- name: DocumentContext
  type: LabelContext
  properties:
    name: "document"
- name: ClauseContext
  type: LabelContext
  properties:
    name: "clause"
    parent: {ref: DocumentContext}
- name: ClauseLabeller
  type: Labeller
  properties:
    id: "clause_labeller"
    sequence: {ref: DecimalNumericSequence}
    context: {ref: DocumentContext}
    type: "clause"
    template: {ref: ClauseLabelTemplate}
`;

import { Engine, loadProfile } from "kaleidl";
import { loadProfileFile } from "kaleidl/node";
import { createLspServer, loadProfileText } from "kaleidl/lsp";
import { lintSarif } from "kaleidl/sarif";

assert.strictEqual(typeof createLspServer, "function");
assert.strictEqual(typeof loadProfileText, "function");

assert.strictEqual(typeof loadProfile, "function");
assert.strictEqual(typeof loadProfileFile, "function");

const profile = loadProfile(PROFILE_YAML);
assert.ok(profile.instances.ClauseLabeller);

const tree = {
  type: "document",
  id: "doc",
  context: "DocumentContext",
  children: [{ type: "clause", id: "c1", context: "ClauseContext" }],
};
const label = new Engine(profile).label(tree).labels.get("c1");
assert.strictEqual(label.reference, "Clause 1");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-smoke-"));
const file = path.join(dir, "profile.yaml");
fs.writeFileSync(file, PROFILE_YAML);
assert.ok(loadProfileFile(file).instances.ClauseLabeller);
const sarif = lintSarif(profile);
assert.strictEqual(sarif.version, "2.1.0");
assert.ok(
  sarif.runs[0].results.some((result) => result.ruleId === "KALEIDL_CONTEXT_WITHOUT_LABELLER"),
);
console.log("kaleidl ESM smoke: import + loadProfile + Engine label + loadProfileFile + lintSarif OK");
