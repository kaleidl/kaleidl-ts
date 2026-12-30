/**
 * The `kaleidl` CLI (kaleidl/kaleidl-ts#109): the subcommands mirroring
 * kaleidl-ruby's `kaleidl` CLI over the vectors — label (json/text/
 * manifest, --catalog, --compiled), verify (a labels map, carried labels
 * and drift), compile, to-lml, validate, lint (text/json/sarif), version
 * and help — plus the bin entry over stdio.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { runCli, type CliIo } from "../src/cli-core.js";
import { loadProfile, profileToCompiled, profileToLml } from "../src/index.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const VECTORS = path.join(ROOT, "vectors");
const PROFILE_YAML = path.join(VECTORS, "profiles", "iso_iec_label_style.yaml");
const PROFILE_LML = path.join(VECTORS, "profiles", "iso_iec_label_style.lml");
const GOLDEN_TREE = path.join(VECTORS, "documents", "golden-tree.json");
const GOLDEN_LABELS = path.join(VECTORS, "expected", "golden-tree-labels.json");
const GOLDEN_MANIFEST = path.join(VECTORS, "expected", "golden-tree-manifest.json");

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
  assert.match(help.out, /to-lml PROFILE/);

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
  assert.deepEqual(JSON.parse(manifest.out), readJson(GOLDEN_MANIFEST));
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
});
