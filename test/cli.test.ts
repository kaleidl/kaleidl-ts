/**
 * The `kaleidl` CLI (kaleidl/kaleidl-ts#109): the subcommands mirroring
 * kaleidl-ruby's `kaleidl` CLI over the vectors — label (json/text/
 * manifest, --catalog, --compiled), label-report (json/text, --catalog,
 * --compiled), verify (a labels map, carried labels
 * and drift), compile, to-lml, validate, lint (text/json/sarif), init
 * and profile list (the convention and flavor catalogues), version and
 * help — plus the bin entry over stdio.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { runCli, type CliIo } from "../src/cli-core.js";
import { Element, Engine, loadProfile, profileToCompiled, profileToLml } from "../src/index.js";
import { loadLml } from "../src/node.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const VECTORS = path.join(ROOT, "vectors");
const CONVENTIONS_FILE = path.join(ROOT, "data", "conventions.json");
const FLAVORS_FILE = path.join(ROOT, "data", "flavors.json");
const PROFILE_YAML = path.join(VECTORS, "profiles", "iso_iec_label_style.yaml");
const PROFILE_LML = path.join(VECTORS, "profiles", "iso_iec_label_style.lml");
const GOLDEN_TREE = path.join(VECTORS, "documents", "golden-tree.json");
const GOLDEN_LABELS = path.join(VECTORS, "expected", "golden-tree-labels.json");
const GOLDEN_MANIFEST = path.join(VECTORS, "expected", "golden-tree-manifest.json");
const ANCHORS_PROFILE_LML = path.join(VECTORS, "profiles", "anchors_label_style.lml");
const ANCHORS_PROFILE_YAML = path.join(VECTORS, "profiles", "anchors_label_style.yaml");
const LABEL_REPORT_TREE = path.join(VECTORS, "documents", "label-report-tree.json");
const LABEL_REPORT_EXPECTED = path.join(VECTORS, "expected", "label-report.json");

interface RunResult {
  status: number;
  out: string;
  err: string;
}

async function run(argv: string[]): Promise<RunResult> {
  let out = "";
  let err = "";
  const io: CliIo = {
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
  };
  const status = await runCli(argv, io);
  return { status, out, err };
}

function readJson(pathName: string): unknown {
  return JSON.parse(fs.readFileSync(pathName, "utf-8"));
}

const SMELLY_YAML = `schema: mn112/1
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
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
- name: dead_labeller
  type: Labeller
  properties:
    id: dead
    context: {ref: DocContext}
    type: figure
`;

test("version, help and the usage errors", async () => {
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  assert.deepEqual(await run(["version"]), {
    status: 0,
    out: `kaleidl ${pkg.version} (engine ${pkg.version})\n`,
    err: "",
  });
  const help = await run(["help"]);
  assert.equal(help.status, 0);
  assert.match(help.out, /^usage: kaleidl <command> \[options\] \[args\]/);
  assert.match(help.out, /lint \[--format text\|json\|sarif\] PROFILE\.\.\./);
  assert.match(
    help.out,
    /label-report \[--catalog FILE\] \[--compiled\] \[--format json\|text\] PROFILE DOCUMENT/,
  );
  assert.match(help.out, /to-lml PROFILE/);
  assert.match(help.out, /init CONVENTION \[--format lml\|yaml\] \[--out FILE\]/);
  assert.match(help.out, /init --flavor <id> \[--format lml\|yaml\] \[--out FILE\]/);
  assert.match(help.out, /profile list \[--conventions\|--flavors\] \[--json\]/);

  const none = await run([]);
  assert.equal(none.status, 2);
  assert.match(none.err, /kaleidl: no command given/);
  const unknown = await run(["frobnicate"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /kaleidl: unknown command "frobnicate"/);
  const missing = await run(["label", PROFILE_YAML]);
  assert.equal(missing.status, 2);
  assert.match(missing.err, /usage: kaleidl label/);
  const badFormat = await run(["label", "--format", "xml", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(badFormat.status, 2);
  assert.match(badFormat.err, /invalid value "xml"/);
});

test("label prints the labels as json (default), text and manifest", async () => {
  const expected = readJson(GOLDEN_LABELS);
  const json = await run(["label", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(json.status, 0);
  assert.equal(json.err, "");
  assert.deepEqual(JSON.parse(json.out), expected);
  assert.deepEqual(json.out.trim().split("\n").length, 1, "one JSON object on one line");

  // The LML realization and the --json flag give the same map.
  const lml = await run(["label", "--json", PROFILE_LML, GOLDEN_TREE]);
  assert.equal(lml.status, 0);
  assert.equal(lml.out, json.out);

  const text = await run(["label", "--format", "text", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(text.status, 0);
  assert.equal(
    text.out.split("\n")[0],
    "scope\t1\tClause 1",
    "id, assignment and reference separated by tabs",
  );
  assert.equal(text.out.trim().split("\n").length, Object.keys(expected as object).length);

  const manifest = await run(["label", "--format", "manifest", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(manifest.status, 0);
  // The vendored golden manifest predates the `anchor` member
  // (kaleidl/kaleidl-rs#136); every entry now carries `anchor: null`
  // for this profile, which declares no anchors.
  const expectedManifest = readJson(GOLDEN_MANIFEST) as Record<string, Record<string, unknown>>;
  for (const entry of Object.values(expectedManifest)) entry.anchor = null;
  assert.deepEqual(JSON.parse(manifest.out), expectedManifest);
});

test("label resolves a host catalog and reads a compiled profile", async () => {
  const vocabProfile = path.join(VECTORS, "profiles", "vocab-label-style.yaml");
  const vocabTree = path.join(VECTORS, "documents", "vocab-tree.json");
  const frenchCatalog = path.join(VECTORS, "documents", "labels-fr.json");
  const french = await run(["label", "--catalog", frenchCatalog, vocabProfile, vocabTree]);
  assert.equal(french.status, 0);
  assert.deepEqual(
    JSON.parse(french.out),
    readJson(path.join(VECTORS, "expected", "vocab-tree-labels-fr.json")),
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-compile-"));
  try {
    const compiled = path.join(dir, "iso.compiled.json");
    const compiledRun = await run(["compile", PROFILE_YAML, compiled]);
    assert.equal(compiledRun.status, 0);
    assert.equal(
      compiledRun.out,
      `${compiled}\t${Buffer.byteLength(fs.readFileSync(compiled, "utf-8"))} bytes\tkaleidl-profile-compiled/1\n`,
    );
    const fromCompiled = await run(["label", "--compiled", compiled, GOLDEN_TREE]);
    assert.equal(fromCompiled.status, 0);
    assert.deepEqual(JSON.parse(fromCompiled.out), readJson(GOLDEN_LABELS));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("label-report prints the error-tolerant report as pretty JSON matching the vector", async () => {
  const expected = readJson(LABEL_REPORT_EXPECTED) as {
    labels: Record<string, { assignment: string; reference: string }>;
    anchors: Record<string, string>;
    errors: Array<{ element: string | null; code: string; message: string }>;
  };
  assert.ok(expected.errors.length > 0, "the vector carries per-element errors");

  const json = await run(["label-report", ANCHORS_PROFILE_LML, LABEL_REPORT_TREE]);
  assert.equal(json.status, 0, "errors in the report do not change the exit status");
  assert.equal(json.err, "");
  assert.deepEqual(JSON.parse(json.out), expected);
  assert.equal(
    json.out,
    `${JSON.stringify(expected, null, 2)}\n`,
    "pretty JSON with a trailing newline, the exact expected file",
  );
  const parsed = JSON.parse(json.out);
  assert.deepEqual(Object.keys(parsed), ["labels", "anchors", "errors"]);
  assert.deepEqual(Object.keys(parsed.labels), ["c1", "n1", "r_good", "c2"]);
  assert.deepEqual(Object.keys(parsed.anchors), ["c1", "n1", "r_good", "c2"]);
  for (const error of parsed.errors) {
    assert.deepEqual(Object.keys(error), ["element", "code", "message"]);
  }

  // The YAML realization gives the same report; --format json is the default.
  const yaml = await run([
    "label-report",
    "--format",
    "json",
    ANCHORS_PROFILE_YAML,
    LABEL_REPORT_TREE,
  ]);
  assert.equal(yaml.status, 0);
  assert.equal(yaml.out, json.out);
});

test("label-report reads a compiled profile and resolves a host catalog", async () => {
  const expected = readJson(LABEL_REPORT_EXPECTED);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-label-report-"));
  try {
    const compiled = path.join(dir, "anchors.compiled.json");
    const compiledRun = await run(["compile", ANCHORS_PROFILE_YAML, compiled]);
    assert.equal(compiledRun.status, 0);
    const fromCompiled = await run([
      "label-report",
      "--compiled",
      compiled,
      LABEL_REPORT_TREE,
    ]);
    assert.equal(fromCompiled.status, 0);
    assert.equal(fromCompiled.err, "");
    assert.equal(fromCompiled.out, `${JSON.stringify(expected, null, 2)}\n`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const vocabProfile = path.join(VECTORS, "profiles", "vocab-label-style.yaml");
  const vocabTree = path.join(VECTORS, "documents", "vocab-tree.json");
  const frenchCatalog = path.join(VECTORS, "documents", "labels-fr.json");
  const french = await run([
    "label-report",
    "--catalog",
    frenchCatalog,
    vocabProfile,
    vocabTree,
  ]);
  assert.equal(french.status, 0);
  assert.equal(french.err, "");
  assert.deepEqual(JSON.parse(french.out), {
    labels: readJson(path.join(VECTORS, "expected", "vocab-tree-labels-fr.json")),
    anchors: {},
    errors: [],
  });
});

test("label-report --format text prints labeled elements then errors", async () => {
  const expected = readJson(LABEL_REPORT_EXPECTED) as {
    labels: Record<string, { assignment: string; reference: string }>;
    anchors: Record<string, string>;
    errors: Array<{ element: string | null; code: string; message: string }>;
  };
  const text = await run([
    "label-report",
    "--format",
    "text",
    ANCHORS_PROFILE_LML,
    LABEL_REPORT_TREE,
  ]);
  assert.equal(text.status, 0);
  assert.equal(text.err, "");
  const labelLines = Object.entries(expected.labels).map(
    ([id, label]) =>
      `${id}\t${label.assignment}\t${label.reference}\t${expected.anchors[id] ?? ""}`,
  );
  const errorLines = expected.errors.map(
    (error) => `${error.code}\t${error.element ?? ""}\t${error.message}`,
  );
  assert.equal(
    text.out,
    [...labelLines, ...errorLines].map((line) => `${line}\n`).join(""),
    "one labeled element per line (id, assignment, reference, anchor), then one error per line (code, element, message)",
  );

  // Without errors the labeled element lines are the three columns of
  // `kaleidl label --format text` plus an empty anchor cell.
  const golden = await run(["label-report", "--format", "text", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(golden.status, 0);
  assert.equal(golden.err, "");
  const goldLabels = readJson(GOLDEN_LABELS) as Record<
    string,
    { assignment: string; reference: string }
  >;
  assert.equal(
    golden.out,
    Object.entries(goldLabels)
      .map(([id, label]) => `${id}\t${label.assignment}\t${label.reference}\t\n`)
      .join(""),
  );
  const strictText = await run(["label", "--format", "text", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(strictText.status, 0);
  assert.deepEqual(
    golden.out
      .trimEnd()
      .split("\n")
      .map((line) => line.split("\t").slice(0, 3).join("\t")),
    strictText.out.trimEnd().split("\n"),
  );
});

test("label-report exits 0 with errors, 2 on usage errors and 1 on load failures", async () => {
  const missing = await run(["label-report"]);
  assert.equal(missing.status, 2);
  assert.equal(missing.out, "");
  assert.match(missing.err, /usage: kaleidl label-report/);
  const oneArg = await run(["label-report", ANCHORS_PROFILE_LML]);
  assert.equal(oneArg.status, 2);
  assert.match(oneArg.err, /usage: kaleidl label-report/);
  const badFormat = await run([
    "label-report",
    "--format",
    "xml",
    ANCHORS_PROFILE_LML,
    LABEL_REPORT_TREE,
  ]);
  assert.equal(badFormat.status, 2);
  assert.match(badFormat.err, /invalid value "xml" \(expected json, text\)/);

  // Missing files and unparsable inputs are load failures (exit 1).
  const missingProfile = await run([
    "label-report",
    path.join(VECTORS, "profiles", "no_such_profile.yaml"),
    LABEL_REPORT_TREE,
  ]);
  assert.equal(missingProfile.status, 1);
  assert.match(missingProfile.err, /^kaleidl: /);
  const missingDocument = await run([
    "label-report",
    ANCHORS_PROFILE_LML,
    path.join(VECTORS, "documents", "no_such_tree.json"),
  ]);
  assert.equal(missingDocument.status, 1);
  assert.match(missingDocument.err, /^kaleidl: /);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-label-report-err-"));
  try {
    const badDocument = path.join(dir, "bad.json");
    fs.writeFileSync(badDocument, "{not json");
    const badDocRun = await run(["label-report", ANCHORS_PROFILE_LML, badDocument]);
    assert.equal(badDocRun.status, 1);
    assert.match(badDocRun.err, /^kaleidl: /);

    const badProfile = path.join(dir, "bad.lml");
    fs.writeFileSync(badProfile, "nonsense {{");
    const badProfileRun = await run(["label-report", badProfile, LABEL_REPORT_TREE]);
    assert.equal(badProfileRun.status, 1);
    assert.match(badProfileRun.err, /^kaleidl: /);

    // A per-element failure is reported in the JSON report with exit 0.
    const smelly = path.join(dir, "smelly.yaml");
    fs.writeFileSync(smelly, SMELLY_YAML);
    const mixed = path.join(dir, "mixed.json");
    fs.writeFileSync(
      mixed,
      JSON.stringify({
        root: {
          type: "document",
          id: "doc",
          context: "DocContext",
          children: [
            { type: "clause", id: "c1" },
            { type: "figure", id: "f1" },
          ],
        },
      }),
    );
    const withErrors = await run(["label-report", smelly, mixed]);
    assert.equal(withErrors.status, 0);
    assert.equal(withErrors.err, "");
    const report = JSON.parse(withErrors.out);
    assert.deepEqual(Object.keys(report.labels), ["c1"]);
    assert.deepEqual(report.anchors, {});
    assert.equal(report.errors.length, 1);
    assert.equal(report.errors[0].element, "f1");
    assert.equal(report.errors[0].code, "KALEIDL_RESOLUTION_ERROR");
    assert.match(report.errors[0].message, /has no label template/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verify compares the labels a document carries against the profile", async () => {
  const ok = await run(["verify", "--labels", GOLDEN_LABELS, PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(ok.status, 0);
  assert.equal(ok.out, "ok\t17 labels\n");
  assert.equal(ok.err, "");

  const okJson = await run([
    "verify",
    "--labels",
    GOLDEN_LABELS,
    "--json",
    PROFILE_LML,
    GOLDEN_TREE,
  ]);
  assert.equal(okJson.status, 0);
  assert.deepEqual(JSON.parse(okJson.out), { ok: true, checked: 17, drift: [] });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-verify-"));
  try {
    // A drifted map: one changed label, one missing and one unexpected.
    const expected = readJson(GOLDEN_LABELS) as Record<string, { assignment: string; reference: string }>;
    const drifted: Record<string, { assignment: string; reference: string }> = {};
    for (const [id, label] of Object.entries(expected)) {
      if (id === "fig_arch") continue; // missing
      drifted[id] =
        id === "scope"
          ? { assignment: "99", reference: "Clause 99" } // changed
          : label;
    }
    drifted.unexpected_id = { assignment: "X", reference: "X" }; // unexpected
    const mapPath = path.join(dir, "drifted.json");
    fs.writeFileSync(mapPath, JSON.stringify(drifted));
    const driftedRun = await run([
      "verify",
      "--labels",
      mapPath,
      "--format",
      "json",
      PROFILE_YAML,
      GOLDEN_TREE,
    ]);
    assert.equal(driftedRun.status, 1);
    const report = JSON.parse(driftedRun.out) as {
      ok: boolean;
      checked: number;
      drift: Array<Record<string, any>>;
    };
    assert.equal(report.ok, false);
    assert.equal(report.checked, 17);
    const kinds = Object.fromEntries(report.drift.map((entry) => [entry.id, entry.kind]));
    assert.equal(kinds.scope, "changed");
    assert.equal(kinds.fig_arch, "missing");
    assert.equal(kinds.unexpected_id, "unexpected");
    const changed = report.drift.find((entry) => entry.id === "scope")!;
    assert.deepEqual(changed.found, { assignment: "99", reference: "Clause 99" });
    assert.deepEqual(changed.expected, { assignment: "1", reference: "Clause 1" });
    assert.equal(changed.provenance.labeller_id, "clause_labeller");
    assert.equal(changed.provenance.sequence_value, "1");
    assert.equal(changed.provenance.position, 1);

    const text = await run(["verify", "--labels", mapPath, PROFILE_YAML, GOLDEN_TREE]);
    assert.equal(text.status, 1);
    assert.match(text.out, /^changed\tscope\tfound=99\texpected=1\t/);
    assert.match(text.out, /drift\t3 of 17 labels\n$/);

    // Labels carried on the tree elements themselves (the `label` field,
    // or the kaleidl-assignment / kaleidl-reference fields).
    const tree = readJson(GOLDEN_TREE) as { root: Record<string, any> };
    const annotate = (node: Record<string, any>, fields: "label" | "kaleidl"): void => {
      const label = expected[node.id];
      if (label) {
        if (fields === "label") {
          node.label = { assignment: label.assignment, reference: label.reference };
        } else {
          node["kaleidl-assignment"] = label.assignment;
          node["kaleidl-reference"] = label.reference;
        }
      }
      for (const child of node.children ?? []) annotate(child, fields);
    };
    annotate(tree.root, "label");
    const inlinePath = path.join(dir, "inline.json");
    fs.writeFileSync(inlinePath, JSON.stringify(tree));
    const inline = await run(["verify", PROFILE_YAML, inlinePath]);
    assert.equal(inline.status, 0);
    assert.equal(inline.out, "ok\t17 labels\n");

    const tree2 = readJson(GOLDEN_TREE) as { root: Record<string, any> };
    annotate(tree2.root, "kaleidl");
    const inline2Path = path.join(dir, "inline2.json");
    fs.writeFileSync(inline2Path, JSON.stringify(tree2));
    const inline2 = await run(["verify", PROFILE_YAML, inline2Path]);
    assert.equal(inline2.status, 0);
    assert.equal(inline2.out, "ok\t17 labels\n");

    // A document carrying no labels at all is a failure.
    const none = await run(["verify", PROFILE_YAML, GOLDEN_TREE]);
    assert.equal(none.status, 1);
    assert.match(none.err, /no labels found in/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("compile and to-lml write the compiled form and the canonical LML", async () => {
  const profile = loadProfile(fs.readFileSync(PROFILE_YAML, "utf-8"));
  const compiled = await run(["compile", PROFILE_YAML]);
  assert.equal(compiled.status, 0);
  assert.equal(compiled.out, `${profileToCompiled(profile)}\n`);
  assert.equal(JSON.parse(compiled.out).schema, "kaleidl-profile-compiled/1");

  const lml = await run(["to-lml", PROFILE_YAML]);
  assert.equal(lml.status, 0);
  assert.equal(lml.out, profileToLml(profile));
  // The LML realization formats to the same canonical profile.
  const fromLml = await run(["to-lml", PROFILE_LML]);
  assert.equal(fromLml.status, 0);
  assert.equal(fromLml.out, lml.out);
});

test("validate loads each profile and reports the failures", async () => {
  const ok = await run(["validate", PROFILE_YAML, PROFILE_LML]);
  assert.equal(ok.status, 0);
  assert.equal(
    ok.out,
    `ok\t${PROFILE_YAML}\t92 instances\nok\t${PROFILE_LML}\t92 instances\n`,
  );
  assert.equal(ok.err, "");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-validate-"));
  try {
    const bad = path.join(dir, "bad.yaml");
    fs.writeFileSync(bad, "not: [valid");
    const failed = await run(["validate", PROFILE_YAML, bad]);
    assert.equal(failed.status, 1);
    assert.match(failed.out, new RegExp(`^ok\\t${PROFILE_YAML.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\t92 instances\\n`));
    assert.match(failed.err, /kaleidl: .*bad\.yaml: /);

    const json = await run(["validate", "--json", PROFILE_YAML, bad]);
    assert.equal(json.status, 1);
    const report = JSON.parse(json.out) as Record<string, Record<string, unknown>>;
    assert.deepEqual(report[PROFILE_YAML], { ok: true, instances: 92 });
    assert.equal(report[bad].ok, false);
    assert.equal(typeof report[bad].error, "string");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("lint prints findings as text, json and SARIF and exits 1 on errors", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-lint-"));
  try {
    const smelly = path.join(dir, "smelly.yaml");
    fs.writeFileSync(smelly, SMELLY_YAML);

    const clean = await run(["lint", PROFILE_YAML]);
    assert.equal(clean.status, 0);
    assert.equal(clean.out, `${PROFILE_YAML}\tok\t0 findings\n`);

    const text = await run(["lint", smelly]);
    assert.equal(text.status, 1);
    const lines = text.out.trim().split("\n").map((line) => line.split("\t"));
    assert.equal(lines.length, 2);
    for (const [profilePath, severity, code, instance] of lines) {
      assert.equal(profilePath, smelly);
      assert.ok(severity === "error" || severity === "warning");
      assert.ok(code === "labeller_without_template" || code === "unreachable_instance");
      assert.equal(instance, "dead_labeller");
    }
    assert.ok(lines.some((line) => line[1] === "error" && line[2] === "labeller_without_template"));
    assert.ok(lines.some((line) => line[1] === "warning" && line[2] === "unreachable_instance"));

    const json = await run(["lint", "--json", smelly]);
    assert.equal(json.status, 1);
    const findings = JSON.parse(json.out) as Record<string, unknown>;
    assert.deepEqual(Object.keys(findings), [smelly]);
    assert.deepEqual(
      await run(["lint", "--format", "json", smelly]),
      json,
    );

    const sarifRun = await run(["lint", "--sarif", smelly, PROFILE_YAML]);
    assert.equal(sarifRun.status, 1);
    const sarif = JSON.parse(sarifRun.out) as {
      version: string;
      runs: Array<{ tool: { driver: { rules: Array<{ id: string }> } }; results: Array<Record<string, any>> }>;
    };
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs.length, 1);
    assert.deepEqual(
      sarif.runs[0].results.map((result) => result.ruleId),
      ["KALEIDL_LABELLER_WITHOUT_TEMPLATE", "KALEIDL_UNREACHABLE_INSTANCE"],
    );
    assert.deepEqual(
      sarif.runs[0].tool.driver.rules.map((rule) => rule.id),
      ["KALEIDL_LABELLER_WITHOUT_TEMPLATE", "KALEIDL_UNREACHABLE_INSTANCE"],
    );
    assert.equal(sarif.runs[0].results[0].level, "error");
    assert.equal(sarif.runs[0].results[1].level, "warning");
    assert.deepEqual(
      await run(["lint", "--format", "sarif", smelly, PROFILE_YAML]),
      sarifRun,
    );

    // --format conflicts with the shorthand flags; an invalid format is a usage error.
    const conflict = await run(["lint", "--format", "json", "--sarif", smelly]);
    assert.equal(conflict.status, 2);
    const badFormat = await run(["lint", "--format", "xml", smelly]);
    assert.equal(badFormat.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the bin entry runs over stdio (version and an LML label)", () => {
  const source = path.join(ROOT, "src", "cli.ts");
  const spawnCli = (args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "--import", "tsx", source, ...args], {
      cwd: ROOT,
      encoding: "utf-8",
    });

  const version = spawnCli(["version"]);
  assert.equal(version.status, 0, version.stderr);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  assert.equal(version.stdout, `kaleidl ${pkg.version} (engine ${pkg.version})\n`);

  const label = spawnCli(["label", PROFILE_LML, GOLDEN_TREE]);
  assert.equal(label.status, 0, label.stderr);
  assert.deepEqual(JSON.parse(label.stdout), readJson(GOLDEN_LABELS));

  const failed = spawnCli(["lint", PROFILE_LML]);
  assert.equal(failed.status, 0, failed.stderr);
  assert.equal(failed.stdout, `${PROFILE_LML}\tok\t0 findings\n`);

  const list = spawnCli(["profile", "list"]);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout.trim().split("\n").length, 7);
  const init = spawnCli(["init", "ietf-rfc"]);
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /^\/\/ IETF RFC label style, in LML/);
});

interface ConventionEntry {
  id: string;
  title: string;
  description: string;
  lml: string;
  yaml: string;
}

interface FlavorEntry extends ConventionEntry {
  upstream: { repo: string; path: string; commit: string; date: string };
  home: string;
}

function conventionsCatalogue(): ConventionEntry[] {
  return (readJson(CONVENTIONS_FILE) as { schema: string; conventions: ConventionEntry[] })
    .conventions;
}

function flavorsCatalogue(): FlavorEntry[] {
  return (readJson(FLAVORS_FILE) as { schema: string; flavors: FlavorEntry[] }).flavors;
}

function instanceTypes(profile: { instances: Record<string, { type: string }> }): Record<string, string> {
  return Object.fromEntries(
    Object.entries(profile.instances).map(([name, instance]) => [name, instance.type]),
  );
}

test("profile list prints the convention catalogue in catalogue order", async () => {
  const catalogue = conventionsCatalogue();
  assert.deepEqual(
    catalogue.map((entry) => entry.id),
    ["ietf-rfc", "ieee-sa", "legal", "patents", "academic", "book", "markdown-docs"],
    "the catalogue keeps the seven conventions in order",
  );

  const text = await run(["profile", "list"]);
  assert.equal(text.status, 0);
  assert.equal(text.err, "");
  assert.equal(
    text.out,
    catalogue
      .map((entry) => `${entry.id}\t${entry.title}\t${entry.description}\n`)
      .join(""),
  );
  assert.equal(text.out.trim().split("\n").length, 7);

  const json = await run(["profile", "list", "--json"]);
  assert.equal(json.status, 0);
  assert.equal(json.err, "");
  const entries = JSON.parse(json.out) as Array<Record<string, string>>;
  assert.deepEqual(
    entries,
    catalogue.map(({ id, title, description }) => ({ id, title, description })),
  );
  assert.deepEqual(Object.keys(entries[0]), ["id", "title", "description"]);

  // Usage errors exit 2.
  const missing = await run(["profile"]);
  assert.equal(missing.status, 2);
  assert.match(missing.err, /usage: kaleidl profile list/);
  const unknown = await run(["profile", "frobnicate"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /unknown profile subcommand "frobnicate"/);
  const extra = await run(["profile", "list", "extra"]);
  assert.equal(extra.status, 2);
  assert.match(extra.err, /usage: kaleidl profile list/);
  const badOption = await run(["profile", "list", "--bogus"]);
  assert.equal(badOption.status, 2);
  assert.match(badOption.err, /usage: kaleidl profile list/);
});

function catalogueField(text: string): string {
  return text.trim().split(/\s+/).join(" ");
}

test("profile list --flavors prints the Metanorma flavor catalogue in catalogue order", async () => {
  const catalogue = flavorsCatalogue();
  assert.equal(catalogue.length, 36, "the catalogue carries the 36 Metanorma flavors");
  assert.deepEqual(
    catalogue.map((entry) => entry.id),
    [...catalogue.map((entry) => entry.id)].sort(),
    "the catalogue is in stable id order",
  );
  assert.equal(catalogue[0].id, "bipm");
  assert.equal(catalogue[catalogue.length - 1].id, "wmo");

  const text = await run(["profile", "list", "--flavors"]);
  assert.equal(text.status, 0);
  assert.equal(text.err, "");
  assert.equal(
    text.out,
    catalogue
      .map(
        (entry) =>
          `${entry.id}\t${catalogueField(entry.title)}\t${catalogueField(entry.description)}\n`,
      )
      .join(""),
  );
  // One tab-separated line per flavor even though the descriptions are
  // multi-line: the text listing collapses their whitespace.
  const lines = text.out.trimEnd().split("\n");
  assert.equal(lines.length, 36);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.split("\t").length, 3, `line ${index} is three fields`);
  }

  const json = await run(["profile", "list", "--flavors", "--json"]);
  assert.equal(json.status, 0);
  assert.equal(json.err, "");
  const entries = JSON.parse(json.out) as Array<Record<string, string>>;
  assert.deepEqual(
    entries,
    catalogue.map(({ id, title, description }) => ({ id, title, description })),
    "the JSON entries keep the catalogue's raw descriptions",
  );
  assert.deepEqual(Object.keys(entries[0]), ["id", "title", "description"]);

  // The default and --conventions stay the convention catalogue.
  const conventions = conventionsCatalogue();
  const defaultList = await run(["profile", "list"]);
  const conventionsFlag = await run(["profile", "list", "--conventions"]);
  assert.equal(conventionsFlag.status, 0);
  assert.equal(conventionsFlag.err, "");
  assert.equal(conventionsFlag.out, defaultList.out);
  assert.equal(conventionsFlag.out.trimEnd().split("\n").length, conventions.length);
  const conventionsJson = await run(["profile", "list", "--conventions", "--json"]);
  assert.equal(conventionsJson.status, 0);
  assert.deepEqual(
    JSON.parse(conventionsJson.out),
    conventions.map(({ id, title, description }) => ({ id, title, description })),
  );

  // --conventions and --flavors are mutually exclusive; usage errors exit 2.
  const both = await run(["profile", "list", "--conventions", "--flavors"]);
  assert.equal(both.status, 2);
  assert.match(both.err, /--conventions and --flavors are mutually exclusive/);
  const bothReversed = await run(["profile", "list", "--flavors", "--conventions"]);
  assert.equal(bothReversed.status, 2);
  assert.match(bothReversed.err, /--conventions and --flavors are mutually exclusive/);
  const extra = await run(["profile", "list", "--flavors", "bipm"]);
  assert.equal(extra.status, 2);
  assert.match(extra.err, /usage: kaleidl profile list/);
});

test("init writes the convention profile sources as lml (default) and yaml", async () => {
  const catalogue = conventionsCatalogue();
  const byId = new Map(catalogue.map((entry) => [entry.id, entry]));

  const lmlOut = await run(["init", "ietf-rfc"]);
  assert.equal(lmlOut.status, 0);
  assert.equal(lmlOut.err, "");
  assert.equal(lmlOut.out, byId.get("ietf-rfc")!.lml);
  const lmlProfile = await loadLml(lmlOut.out);
  assert.ok(Object.keys(lmlProfile.instances).length > 0, "the LML source loads as a profile");

  const yamlOut = await run(["init", "ietf-rfc", "--format", "yaml"]);
  assert.equal(yamlOut.status, 0);
  assert.equal(yamlOut.err, "");
  assert.equal(yamlOut.out, byId.get("ietf-rfc")!.yaml);
  const yamlProfile = loadProfile(yamlOut.out);
  assert.deepEqual(
    instanceTypes(lmlProfile),
    instanceTypes(yamlProfile),
    "the LML and YAML realizations declare the same instances",
  );

  // Every convention's sources are the catalogue's exact sources and load.
  for (const entry of catalogue) {
    const lml = await run(["init", entry.id]);
    assert.equal(lml.status, 0, lml.err);
    assert.equal(lml.out, entry.lml);
    const yaml = await run(["init", entry.id, "--format", "yaml"]);
    assert.equal(yaml.status, 0, yaml.err);
    assert.equal(yaml.out, entry.yaml);
    assert.deepEqual(
      instanceTypes(await loadLml(lml.out)),
      instanceTypes(loadProfile(yaml.out)),
      `${entry.id}: the LML and YAML realizations declare the same instances`,
    );
  }

  // --out writes the source to FILE instead of printing it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-init-"));
  try {
    const lmlFile = path.join(dir, "ietf-rfc.lml");
    const written = await run(["init", "ietf-rfc", "--out", lmlFile]);
    assert.equal(written.status, 0);
    assert.equal(written.err, "");
    const lmlSource = fs.readFileSync(lmlFile, "utf-8");
    assert.equal(lmlSource, byId.get("ietf-rfc")!.lml);
    assert.equal(written.out, `${lmlFile}\t${Buffer.byteLength(lmlSource, "utf8")} bytes\n`);
    assert.ok(Object.keys((await loadLml(lmlSource)).instances).length > 0);

    const yamlFile = path.join(dir, "ietf-rfc.yaml");
    const writtenYaml = await run(["init", "ietf-rfc", "--format", "yaml", "--out", yamlFile]);
    assert.equal(writtenYaml.status, 0);
    assert.equal(writtenYaml.err, "");
    const yamlSource = fs.readFileSync(yamlFile, "utf-8");
    assert.equal(yamlSource, byId.get("ietf-rfc")!.yaml);
    assert.equal(writtenYaml.out, `${yamlFile}\t${Buffer.byteLength(yamlSource, "utf8")} bytes\n`);
    loadProfile(yamlSource);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Unknown convention exits 2 and names the valid ids.
  const unknown = await run(["init", "nope"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /kaleidl: unknown convention "nope"/);
  for (const entry of catalogue) {
    assert.ok(unknown.err.includes(entry.id), `the error names ${entry.id}`);
  }

  // Missing argument and invalid format are usage errors.
  const missing = await run(["init"]);
  assert.equal(missing.status, 2);
  assert.match(missing.err, /usage: kaleidl init/);
  const badFormat = await run(["init", "ietf-rfc", "--format", "xml"]);
  assert.equal(badFormat.status, 2);
  assert.match(badFormat.err, /invalid value "xml"/);
});

test("init --flavor writes the Metanorma flavor profile sources as lml (default) and yaml", async () => {
  const catalogue = flavorsCatalogue();
  const byId = new Map(catalogue.map((entry) => [entry.id, entry]));

  const lmlOut = await run(["init", "--flavor", "bipm"]);
  assert.equal(lmlOut.status, 0);
  assert.equal(lmlOut.err, "");
  assert.equal(lmlOut.out, byId.get("bipm")!.lml);
  const lmlProfile = await loadLml(lmlOut.out);
  assert.ok(Object.keys(lmlProfile.instances).length > 0, "the LML source loads as a profile");

  const yamlOut = await run(["init", "--flavor", "bipm", "--format", "yaml"]);
  assert.equal(yamlOut.status, 0);
  assert.equal(yamlOut.err, "");
  assert.equal(yamlOut.out, byId.get("bipm")!.yaml);
  const yamlProfile = loadProfile(yamlOut.out);
  assert.deepEqual(
    instanceTypes(lmlProfile),
    instanceTypes(yamlProfile),
    "the LML and YAML realizations declare the same instances",
  );

  // Every flavor's sources are the catalogue's exact sources, and its
  // YAML realization loads.
  const yamlTypes = new Map<string, Record<string, string>>();
  for (const entry of catalogue) {
    const lml = await run(["init", "--flavor", entry.id]);
    assert.equal(lml.status, 0, lml.err);
    assert.equal(lml.out, entry.lml, `${entry.id}: the lml source`);
    const yaml = await run(["init", "--flavor", entry.id, "--format", "yaml"]);
    assert.equal(yaml.status, 0, yaml.err);
    assert.equal(yaml.out, entry.yaml, `${entry.id}: the yaml source`);
    const profile = loadProfile(yaml.out);
    assert.ok(Object.keys(profile.instances).length > 0, `${entry.id}: the YAML source loads`);
    yamlTypes.set(entry.id, instanceTypes(profile));
  }

  // The LML sources are the SSOT of the same instance data (a
  // representative sample: parsing all 36 LML profiles takes ~12s).
  for (const id of ["bipm", "iso", "oiml-cs", "wmo"]) {
    const lml = await run(["init", "--flavor", id]);
    assert.equal(lml.status, 0, lml.err);
    assert.deepEqual(
      instanceTypes(await loadLml(lml.out)),
      yamlTypes.get(id),
      `${id}: the LML and YAML realizations declare the same instances`,
    );
  }

  // --out writes the source to FILE instead of printing it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-init-flavor-"));
  try {
    const lmlFile = path.join(dir, "bipm.lml");
    const written = await run(["init", "--flavor", "bipm", "--out", lmlFile]);
    assert.equal(written.status, 0);
    assert.equal(written.err, "");
    const lmlSource = fs.readFileSync(lmlFile, "utf-8");
    assert.equal(lmlSource, byId.get("bipm")!.lml);
    assert.equal(written.out, `${lmlFile}\t${Buffer.byteLength(lmlSource, "utf8")} bytes\n`);
    assert.ok(Object.keys((await loadLml(lmlSource)).instances).length > 0);

    const yamlFile = path.join(dir, "bipm.yaml");
    const writtenYaml = await run([
      "init",
      "--flavor",
      "bipm",
      "--format",
      "yaml",
      "--out",
      yamlFile,
    ]);
    assert.equal(writtenYaml.status, 0);
    assert.equal(writtenYaml.err, "");
    const yamlSource = fs.readFileSync(yamlFile, "utf-8");
    assert.equal(yamlSource, byId.get("bipm")!.yaml);
    assert.equal(writtenYaml.out, `${yamlFile}\t${Buffer.byteLength(yamlSource, "utf8")} bytes\n`);
    loadProfile(yamlSource);

    // The --flag=value forms are accepted too.
    const equals = await run(["init", "--flavor=bipm", "--format=yaml"]);
    assert.equal(equals.status, 0);
    assert.equal(equals.out, byId.get("bipm")!.yaml);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  // Unknown flavor exits 2 and names the valid ids.
  const unknown = await run(["init", "--flavor", "nope"]);
  assert.equal(unknown.status, 2);
  assert.match(unknown.err, /kaleidl: unknown flavor "nope"/);
  for (const entry of catalogue) {
    assert.ok(unknown.err.includes(entry.id), `the error names ${entry.id}`);
  }

  // Conflicts and usage errors exit 2.
  const conflict = await run(["init", "ietf-rfc", "--flavor", "bipm"]);
  assert.equal(conflict.status, 2);
  assert.match(conflict.err, /init takes either a convention argument or --flavor, not both/);
  const missingValue = await run(["init", "--flavor"]);
  assert.equal(missingValue.status, 2);
  assert.match(missingValue.err, /usage: kaleidl init/);
  const badFormat = await run(["init", "--flavor", "bipm", "--format", "txt"]);
  assert.equal(badFormat.status, 2);
  assert.match(badFormat.err, /invalid value "txt"/);
  const extra = await run(["init", "ietf-rfc", "extra"]);
  assert.equal(extra.status, 2);
  assert.match(extra.err, /usage: kaleidl init/);
});

const DIFF_OLD_YAML = `schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "old"
    contexts: [ref: DocContext]
    labellers: ["id:clause_labeller", "id:legacy_labeller"]
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: LegacyTemplate
  type: LabelTemplate
  properties: { pattern: "L" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
- name: legacy_labeller
  type: Labeller
  properties:
    id: legacy_labeller
    context: {ref: DocContext}
    type: legacy
    template: [ref: LegacyTemplate]
    anchor: "legacy"
`;

const DIFF_NEW_YAML = `schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "new"
    contexts: [ref: DocContext]
    labellers: ["id:clause_labeller", "id:extra_labeller"]
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: ClauseGlobalTemplate
  type: LabelTemplate
  properties: { pattern: "Clause %n" }
- name: ExtraTemplate
  type: LabelTemplate
  properties: { pattern: "X" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
    global_template: [ref: ClauseGlobalTemplate]
    anchor: "clause-%h"
- name: extra_labeller
  type: Labeller
  properties:
    id: extra_labeller
    context: {ref: DocContext}
    type: extra
    template: [ref: ExtraTemplate]
    anchor: "extra"
`;

const DIFF_TREE = {
  root: {
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      { type: "clause", id: "c1" },
      { type: "extra", id: "e1" },
      { type: "legacy", id: "l1" },
    ],
  },
};

test("diff compares labels and anchors across two profiles", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-diff-"));
  try {
    const oldProfile = path.join(dir, "old.yaml");
    const newProfile = path.join(dir, "new.yaml");
    const doc = path.join(dir, "tree.json");
    fs.writeFileSync(oldProfile, DIFF_OLD_YAML);
    fs.writeFileSync(newProfile, DIFF_NEW_YAML);
    fs.writeFileSync(doc, JSON.stringify(DIFF_TREE));

    const changes = [
      { element: "c1", field: "reference", old: "1", new: "Clause 1" },
      { element: "c1", field: "anchor", old: null, new: "clause-1" },
      { element: "e1", field: "assignment", old: null, new: "X" },
      { element: "e1", field: "reference", old: null, new: "X" },
      { element: "e1", field: "anchor", old: null, new: "extra" },
      { element: "l1", field: "assignment", old: "L", new: null },
      { element: "l1", field: "reference", old: "L", new: null },
      { element: "l1", field: "anchor", old: "legacy", new: null },
    ];
    const json = await run(["diff", "--format", "json", oldProfile, newProfile, doc]);
    assert.equal(json.status, 0);
    assert.equal(json.err, "");
    assert.deepEqual(JSON.parse(json.out), { changes });
    assert.deepEqual(
      await run(["diff", oldProfile, newProfile, doc]),
      {
        status: 0,
        out: changes
          .map(
            (change) =>
              `${change.element}\t${change.field}\t${change.old ?? ""}\t${change.new ?? ""}\n`,
          )
          .join(""),
        err: "",
      },
      "text is the default format",
    );

    // The same profile on both sides changes nothing.
    const same = await run(["diff", "--format", "json", newProfile, newProfile, doc]);
    assert.equal(same.status, 0);
    assert.deepEqual(JSON.parse(same.out), { changes: [] });
    const sameText = await run(["diff", newProfile, newProfile, doc]);
    assert.equal(sameText.status, 0);
    assert.equal(sameText.out, "");

    // Usage errors exit 2.
    const missing = await run(["diff", oldProfile, newProfile]);
    assert.equal(missing.status, 2);
    assert.match(missing.err, /usage: kaleidl diff/);
    const badFormat = await run(["diff", "--format", "xml", oldProfile, newProfile, doc]);
    assert.equal(badFormat.status, 2);
    assert.match(badFormat.err, /invalid value "xml"/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("label --format manifest includes the anchor member", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-anchor-"));
  try {
    const profile = path.join(dir, "new.yaml");
    const doc = path.join(dir, "tree.json");
    fs.writeFileSync(profile, DIFF_NEW_YAML);
    fs.writeFileSync(doc, JSON.stringify(DIFF_TREE));
    const manifest = await run(["label", "--format", "manifest", profile, doc]);
    assert.equal(manifest.status, 0);
    const entries = JSON.parse(manifest.out) as Record<string, Record<string, unknown>>;
    assert.strictEqual(entries.c1.anchor, "clause-1");
    assert.strictEqual(entries.e1.anchor, "extra");
    assert.deepEqual(Object.keys(entries.c1), [
      "assignment",
      "reference",
      "hierarchical",
      "sequence_value",
      "position",
      "labeller_id",
      "anchor",
    ]);
    // The default JSON output stays the assignment/reference map.
    const json = await run(["label", profile, doc]);
    assert.equal(json.status, 0);
    assert.deepEqual(JSON.parse(json.out), {
      c1: { assignment: "1", reference: "Clause 1" },
      e1: { assignment: "X", reference: "X" },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("label --format jsonld prints the JSON-LD manifest", async () => {
  const help = await run(["help"]);
  assert.match(
    help.out,
    /label \[--catalog FILE\] \[--format json\|text\|manifest\|jsonld\]/,
  );

  const jsonld = await run(["label", "--format", "jsonld", PROFILE_YAML, GOLDEN_TREE]);
  assert.equal(jsonld.status, 0);
  assert.equal(jsonld.err, "");
  assert.ok(jsonld.out.endsWith("\n"));

  // The command prints exactly Result#manifestJsonLdJson() for the same
  // profile and tree.
  const doc = readJson(GOLDEN_TREE) as { root: Record<string, any> };
  const build = (node: any): Element =>
    new Element({
      type: node.type,
      id: node.id,
      context: node.context,
      target: node.target,
      children: (node.children ?? []).map(build),
    });
  const profile = loadProfile(fs.readFileSync(PROFILE_YAML, "utf-8"));
  const result = new Engine(profile).label(build(doc.root)).result;
  assert.equal(jsonld.out, result.manifestJsonLdJson());

  const parsed = JSON.parse(jsonld.out);
  assert.deepEqual(Object.keys(parsed), ["@context", "@type", "schema", "labels"]);
  assert.deepEqual(parsed["@context"], {
    "@vocab": "https://www.kaleidl.org/ns#",
    labels: { "@container": "@list" },
  });
  assert.equal(parsed["@type"], "LabelManifest");
  assert.equal(parsed.schema, "kaleidl-label-manifest-jsonld/1");
  const expectedManifest = readJson(GOLDEN_MANIFEST) as Record<string, unknown>;
  assert.deepEqual(
    parsed.labels.map((entry: any) => entry.element),
    Object.keys(expectedManifest),
  );
  assert.equal(jsonld.out, JSON.stringify(parsed, null, 2) + "\n");

  // The compiled profile takes the same path.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-jsonld-"));
  try {
    const compiled = path.join(dir, "iso.compiled.json");
    assert.equal((await run(["compile", PROFILE_YAML, compiled])).status, 0);
    const fromCompiled = await run([
      "label",
      "--format",
      "jsonld",
      "--compiled",
      compiled,
      GOLDEN_TREE,
    ]);
    assert.equal(fromCompiled.status, 0);
    assert.equal(fromCompiled.out, jsonld.out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const LINT_DOCUMENT_TREE = {
  root: {
    type: "document",
    id: "doc",
    children: [
      { type: "clause" },
      { type: "clause", id: "a", target: "a" },
      { type: "clause", id: "a" },
      { type: "clause", id: "b", target: "nowhere" },
    ],
  },
};

const LINT_DOCUMENT_FINDINGS = [
  {
    code: "missing_element_id",
    severity: "warning",
    element: null,
    message: "Element of type 'clause' has no id.",
  },
  {
    code: "self_target",
    severity: "error",
    element: "a",
    message: "Element 'a' targets itself.",
  },
  {
    code: "duplicate_element_id",
    severity: "error",
    element: "a",
    message: "Element id 'a' is used by more than one element.",
  },
  {
    code: "dangling_target",
    severity: "error",
    element: "b",
    message: "Element 'b' targets unknown element id 'nowhere'.",
  },
];

test("lint-document prints findings as text, json and SARIF and exits 0", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-cli-lint-doc-"));
  try {
    const doc = path.join(dir, "tree.json");
    fs.writeFileSync(doc, JSON.stringify(LINT_DOCUMENT_TREE));

    const text = await run(["lint-document", doc]);
    assert.equal(text.status, 0);
    assert.equal(text.err, "");
    assert.equal(
      text.out,
      LINT_DOCUMENT_FINDINGS.map(
        (finding) =>
          `${finding.code}\t${finding.severity}\t${finding.element ?? ""}\t${finding.message}\n`,
      ).join(""),
    );

    const json = await run(["lint-document", "--format", "json", doc]);
    assert.equal(json.status, 0);
    assert.deepEqual(JSON.parse(json.out), LINT_DOCUMENT_FINDINGS);
    assert.deepEqual(await run(["lint-document", "--json", doc]), json);

    const sarifRun = await run(["lint-document", "--format", "sarif", doc]);
    assert.equal(sarifRun.status, 0);
    const sarif = JSON.parse(sarifRun.out) as {
      version: string;
      runs: Array<{
        tool: { driver: { rules: Array<{ id: string }> } };
        results: Array<Record<string, any>>;
      }>;
    };
    assert.equal(sarif.version, "2.1.0");
    assert.equal(sarif.runs.length, 1);
    const ruleIds = [
      "KALEIDL_MISSING_ELEMENT_ID",
      "KALEIDL_SELF_TARGET",
      "KALEIDL_DUPLICATE_ELEMENT_ID",
      "KALEIDL_DANGLING_TARGET",
    ];
    assert.deepEqual(
      sarif.runs[0].results.map((result) => result.ruleId),
      ruleIds,
    );
    assert.deepEqual(
      sarif.runs[0].tool.driver.rules.map((rule) => rule.id),
      ruleIds,
    );
    assert.equal(sarif.runs[0].results[0].level, "warning");
    assert.equal(sarif.runs[0].results[1].level, "error");
    assert.deepEqual(await run(["lint-document", "--sarif", doc]), sarifRun);

    // A clean document prints nothing in text and an empty JSON array.
    const clean = path.join(dir, "clean.json");
    fs.writeFileSync(
      clean,
      JSON.stringify({ root: { type: "document", id: "doc", children: [] } }),
    );
    const cleanText = await run(["lint-document", clean]);
    assert.equal(cleanText.status, 0);
    assert.equal(cleanText.out, "");
    const cleanJson = await run(["lint-document", "--format", "json", clean]);
    assert.equal(cleanJson.status, 0);
    assert.deepEqual(JSON.parse(cleanJson.out), []);

    // Usage errors exit 2.
    const missing = await run(["lint-document"]);
    assert.equal(missing.status, 2);
    assert.match(missing.err, /usage: kaleidl lint-document/);
    const badFormat = await run(["lint-document", "--format", "xml", doc]);
    assert.equal(badFormat.status, 2);
    assert.match(badFormat.err, /invalid value "xml"/);
    const conflict = await run(["lint-document", "--format", "json", "--sarif", doc]);
    assert.equal(conflict.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
