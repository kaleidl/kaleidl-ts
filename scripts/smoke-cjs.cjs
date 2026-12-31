// Pack smoke (CJS): a plain require() of the installed tarball's entry
// points (core, node loaders, LSP, SARIF) — no tsx, no strip-types —
// driving one real engine run each (loadProfileFile + one label; the LSP
// server factory; kaleidl/sarif through dynamic import()).
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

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

const { Engine, loadProfile } = require("kaleidl");
const { loadProfileFile } = require("kaleidl/node");
const { createLspServer, loadProfileText } = require("kaleidl/lsp");

assert.strictEqual(typeof loadProfile, "function");
assert.strictEqual(typeof loadProfileFile, "function");
assert.strictEqual(typeof createLspServer, "function");
assert.strictEqual(typeof loadProfileText, "function");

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
// `kaleidl/sarif` is ESM-only (precono is an ESM-only package): a CJS
// host reaches it through dynamic import().
import("kaleidl/sarif")
  .then(({ diagnosticsSarif }) => {
    assert.strictEqual(diagnosticsSarif([]).version, "2.1.0");
    console.log("kaleidl CJS smoke: require + loadProfile + Engine label + loadProfileFile + kaleidl/sarif OK");
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
