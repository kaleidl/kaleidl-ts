/**
 * The `kaleidl` command line (kaleidl/kaleidl-ts#109): the user-facing
 * subcommands mirroring kaleidl-ruby's `kaleidl` CLI, dispatched over the
 * package's public APIs — label, label-report, diff, verify, compile,
 * to-lml, validate, lint, lint-document, init (convention and flavor
 * profiles), profile list, mcp, lsp and version.
 *
 * A profile path ending in `.yaml` or `.yml` parses as YAML, anything
 * else as LML (modules resolve relative to the profile file); `--compiled`
 * reads the compiled form instead. A document is JSON in the testsuite
 * vectors' shape: a `root` element (or the bare element) carrying id,
 * type, context, definition, number, target and children.
 *
 * CJS-safe: the module uses no `import.meta` and no top-level await, so
 * the dual build compiles it unchanged; the loaders resolve the grammar
 * through `createRequire` of the running entry, and the SARIF projection
 * (an ESM-only module, precono being ESM-only) is imported only for
 * `lint --sarif`.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { useNodeCldrData } from "rhoella/node";
import { artifactsPath } from "rhoella-cldr";
import {
  COMPILED_PROFILE_SCHEMA,
  Engine,
  convention,
  conventions,
  documentLintDiagnostics,
  flavor,
  flavors,
  lint,
  lintDiagnostics,
  lintDocument,
  loadProfileCompiled,
  profileToCompiled,
  profileToLml,
  type Convention,
  type Finding,
  type Flavor,
  type Label,
  type Profile,
  type Result,
} from "./index.js";
import { nodeLoaders, type NodeLoaders } from "./node-loaders.js";
import { buildElement, documentRoot, walkIds } from "./document.js";
import { createMcpServer } from "./mcp.js";
import { serveLspStdio } from "./lsp-server.js";

/** The text sinks of a CLI run; `input` is the byte/line source an
 * interactive subcommand (`mcp`) reads, defaulting to process.stdin. */
export interface CliIo {
  out(text: string): void;
  err(text: string): void;
  input?: AsyncIterable<string | Buffer>;
}

const defaultIo: CliIo = {
  out: (text) => {
    process.stdout.write(text);
  },
  err: (text) => {
    process.stderr.write(text);
  },
};

export const USAGE = `usage: kaleidl <command> [options] [args]

commands:
  label [--catalog FILE] [--format json|text|manifest|jsonld] [--compiled] PROFILE DOCUMENT
      label the document tree with the profile; prints the labels
      keyed by element id (assignment and reference); manifest adds
      each label's provenance: hierarchical path, sequence_value,
      position, labeller_id and anchor; jsonld prints the label manifest
      as a JSON-LD document (kaleidl-label-manifest-jsonld/1); --compiled
      reads a compiled profile
  label-report [--catalog FILE] [--compiled] [--format json|text] PROFILE DOCUMENT
      label the document error-tolerantly: a per-element rendering
      failure is recorded instead of aborting the run, and the elements
      that rendered keep their labels and anchors; with --format json
      (default) prints the conformance report as pretty JSON —
      { "labels": { id: { assignment, reference } },
        "anchors": { id: anchor },
        "errors": [ { element, code, message } ] }
      (labels/anchors in document order, errors in document/plan order);
      with --format text prints one labeled element per line
      (id<TAB>assignment<TAB>reference<TAB>anchor, anchor empty when
      none), then one error per line (code<TAB>element<TAB>message,
      element empty when null); exits 0 even when errors is non-empty
  diff [--format text|json] OLD_PROFILE NEW_PROFILE DOCUMENT
      label the document under both profiles and print every differing
      label field (assignment, reference, hierarchical) and anchor per
      element id: one line element<TAB>field<TAB>old<TAB>new per change
      (empty cell for null) with --format text, or a {"changes": [...]}
      JSON object with --format json
  verify [--labels FILE] [--catalog FILE] [--format text|json] [--compiled] PROFILE DOCUMENT
      re-label the document and check the labels the document
      carries — each element's "label" (or "kaleidl-assignment" /
      "kaleidl-reference") field, or a {id: label} map given with
      --labels — against the profile; every element whose label
      differs is reported with its expected label and provenance,
      and the command exits 1 on any drift
  compile PROFILE [OUT]
      compile the profile to the cache form (JSON) — loads without
      the grammar; printed to stdout, or written to OUT
  to-lml PROFILE
      print the canonical LML realization of a profile
  init CONVENTION [--format lml|yaml] [--out FILE]
  init --flavor <id> [--format lml|yaml] [--out FILE]
      write a convention or flavor profile's source (default lml; yaml
      writes the YAML realization) to FILE, or to stdout when --out
      is omitted; an unknown CONVENTION or flavor exits 2 naming the
      valid ids; see \`profile list\` for the conventions and
      \`profile list --flavors\` for the flavors
  profile list [--conventions|--flavors] [--json]
      list a profile catalogue: the convention profiles by default
      (--conventions), or the Metanorma flavor profiles (--flavors);
      one id<TAB>title<TAB>description line per profile, or a JSON
      array of {id, title, description} entries in catalogue order
      with --json
  validate [--json] PROFILE...
      load each profile; the first failure exits 1 (--json prints a
      {path: {ok, instances} | {ok: false, error}} object)
  lint [--format text|json|sarif] PROFILE...
      the profile lint: instances no path from the style reaches,
      contexts no labeller labels in, labellers without a template,
      duplicate labeller ids, sequences shadowing a built-in; one
      finding per line (path, severity, code, instance, message)
      with --format text, a {path: [findings]} JSON object with
      --format json, or a SARIF 2.1.0 log with --format sarif;
      --json / --sarif are shorthands for those formats; exits 1 on
      any "error" finding
  lint-document [--format text|json|sarif] DOCUMENT
      the document lint (no profile needed): elements without an id,
      duplicate element ids, self targets and dangling targets; one
      line code<TAB>severity<TAB>element<TAB>message per finding (empty
      element cell for null) with --format text, a findings JSON array
      with --format json, or a SARIF 2.1.0 log with --format sarif;
      --json / --sarif are shorthands for those formats
  mcp
      run the MCP (Model Context Protocol) server on stdio:
      newline-delimited JSON-RPC 2.0 on stdin/stdout with twelve read-only
      tools — validate_profile, lint_profile, label_document,
      format_lml, list_sequences, explain_label, lint_document,
      label_report, list_conventions, get_convention, list_flavors and
      get_flavor — plus the catalogue resources (kaleidl://sequences,
      kaleidl://conventions, kaleidl://flavors and their {id} templates),
      three worked prompts and completion/complete suggestions for the
      resource-template ids and prompt arguments (see docs/mcp.md)
  lsp [--stdio]
      the LML language server over stdin/stdout (Content-Length framed
      JSON-RPC): diagnostics, completion, hover, document symbols,
      go-to-definition, code actions, formatting, references, rename and
      semantic tokens; exits on shutdown/exit
  version
      the package version (the engine has the same version)

A profile path ending in .yaml or .yml parses as YAML, anything else
as LML. A document is JSON in the testsuite vectors' shape: a "root"
element (or the bare element) carrying id, type, context, definition,
number, target and children.
`;

/** A CLI-level failure carrying its exit status (2 for a usage error,
 * 1 for a failed run). */
class Failure extends Error {
  readonly status: number;

  constructor(message: string, status = 1) {
    super(message);
    this.status = status;
  }
}

function usageFailure(usageLine: string): Failure {
  return new Failure(usageLine, 2);
}

const LABEL_USAGE =
  "usage: kaleidl label [--catalog FILE] [--format json|text|manifest|jsonld] [--compiled] PROFILE DOCUMENT";
const LABEL_REPORT_USAGE =
  "usage: kaleidl label-report [--catalog FILE] [--compiled] [--format json|text] PROFILE DOCUMENT";
const VERIFY_USAGE =
  "usage: kaleidl verify [--labels FILE] [--catalog FILE] [--format text|json] [--compiled] PROFILE DOCUMENT";
const COMPILE_USAGE = "usage: kaleidl compile PROFILE [OUT]";
const TO_LML_USAGE = "usage: kaleidl to-lml PROFILE";
const INIT_USAGE =
  "usage: kaleidl init CONVENTION [--format lml|yaml] [--out FILE]\n" +
  "       kaleidl init --flavor <id> [--format lml|yaml] [--out FILE]";
const PROFILE_USAGE = "usage: kaleidl profile list [--conventions|--flavors] [--json]";
const VALIDATE_USAGE = "usage: kaleidl validate [--json] PROFILE...";
const LINT_USAGE = "usage: kaleidl lint [--format text|json|sarif] [--json] [--sarif] PROFILE...";
const MCP_USAGE = "usage: kaleidl mcp";
const DIFF_USAGE = "usage: kaleidl diff [--format text|json] OLD_PROFILE NEW_PROFILE DOCUMENT";
const LINT_DOCUMENT_USAGE =
  "usage: kaleidl lint-document [--format text|json|sarif] [--json] [--sarif] DOCUMENT";
const LSP_USAGE = "usage: kaleidl lsp [--stdio]";

type OptionSpec = Record<string, { type: "string" | "boolean" }>;

interface ParsedArgs {
  values: Record<string, string | boolean | undefined>;
  positionals: string[];
}

function parseCommand(argv: string[], options: OptionSpec, usageLine: string): ParsedArgs {
  try {
    const parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
    return {
      values: parsed.values as Record<string, string | boolean | undefined>,
      positionals: parsed.positionals,
    };
  } catch (error) {
    throw new Failure(`${(error as Error).message}\n${usageLine}`, 2);
  }
}

function stringOption(
  values: Record<string, string | boolean | undefined>,
  name: string,
  usageLine: string,
): string | undefined {
  const value = values[name];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw usageFailure(usageLine);
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(pathName: string): unknown {
  return JSON.parse(fs.readFileSync(pathName, "utf-8"));
}

let sharedLoaders: NodeLoaders | null = null;

/** The node loaders wired with the CLDR data package and the grammar
 * resolved from the running entry (the installed bin or `src/cli.ts`
 * under tsx — neither needs `import.meta`). */
function profileLoaders(): NodeLoaders {
  if (sharedLoaders === null) {
    const entry = process.argv[1]
      ? path.resolve(process.argv[1])
      : path.join(process.cwd(), "kaleidl-cli.js");
    const resolveFromEntry = createRequire(entry);
    useNodeCldrData(artifactsPath());
    sharedLoaders = nodeLoaders((spec) => resolveFromEntry.resolve(spec));
  }
  return sharedLoaders;
}

/** The profile a path names: the compiled form with `--compiled`, the
 * YAML or LML realization otherwise. */
async function loadProfileArg(profilePath: string, compiled = false): Promise<Profile> {
  if (compiled) return loadProfileCompiled(fs.readFileSync(profilePath, "utf-8"));
  return profileLoaders().loadProfile(profilePath);
}

function manifestEntry(label: Label) {
  return {
    assignment: label.value,
    reference: label.reference,
    hierarchical: label.hierarchical ?? null,
    sequence_value: label.sequenceValue ?? null,
    position: label.position ?? null,
    labeller_id: label.labellerId ?? null,
    anchor: label.anchor ?? null,
  };
}

async function labelCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      catalog: { type: "string" },
      format: { type: "string" },
      compiled: { type: "boolean" },
      json: { type: "boolean" },
    },
    LABEL_USAGE,
  );
  const [profilePath, documentPath] = positionals;
  if (!profilePath || !documentPath) throw usageFailure(LABEL_USAGE);
  const formatOption = stringOption(values, "format", LABEL_USAGE);
  if (formatOption !== undefined && values.json) throw usageFailure(LABEL_USAGE);
  const format = formatOption ?? "json";
  if (!["json", "text", "manifest", "jsonld"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected json, text, manifest, jsonld)`,
      2,
    );
  }
  const catalogPath = stringOption(values, "catalog", LABEL_USAGE);
  const profile = await loadProfileArg(profilePath, Boolean(values.compiled));
  const element = buildElement(documentRoot(readJson(documentPath)));
  const catalog =
    catalogPath === undefined ? {} : (readJson(catalogPath) as Record<string, string>);
  const result = new Engine(profile, catalog).label(element).result;
  const labels = result.labelsByElementId();
  if (format === "text") {
    for (const [id, label] of Object.entries(labels)) {
      io.out(`${id}\t${label.value}\t${label.reference}\n`);
    }
  } else if (format === "manifest") {
    io.out(`${JSON.stringify(result.manifest())}\n`);
  } else if (format === "jsonld") {
    io.out(result.manifestJsonLdJson());
  } else {
    const out: Record<string, { assignment: string; reference: string }> = {};
    for (const [id, label] of Object.entries(labels)) {
      out[id] = { assignment: label.value, reference: label.reference };
    }
    io.out(`${JSON.stringify(out)}\n`);
  }
  return 0;
}

/** `kaleidl label-report`: error-tolerant labeling (kaleidl/kaleidl-ts#147,
 * kaleidl/kaleidl-rs#136). A per-element rendering failure is recorded in
 * `errors` and that element omitted, while every element that rendered
 * keeps its label. The JSON report is the conformance shape
 * (`vectors/expected/label-report.json`): `{ labels, anchors, errors }`
 * with labels/anchors in document order and errors in document/plan
 * order. The command exits 0 even when `errors` is non-empty — the report
 * is the result. */
async function labelReportCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      catalog: { type: "string" },
      format: { type: "string" },
      compiled: { type: "boolean" },
    },
    LABEL_REPORT_USAGE,
  );
  const [profilePath, documentPath] = positionals;
  if (!profilePath || !documentPath) throw usageFailure(LABEL_REPORT_USAGE);
  const formatOption = stringOption(values, "format", LABEL_REPORT_USAGE);
  const format = formatOption ?? "json";
  if (!["json", "text"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected json, text)`,
      2,
    );
  }
  const catalogPath = stringOption(values, "catalog", LABEL_REPORT_USAGE);
  const profile = await loadProfileArg(profilePath, Boolean(values.compiled));
  const element = buildElement(documentRoot(readJson(documentPath)));
  const catalog =
    catalogPath === undefined ? {} : (readJson(catalogPath) as Record<string, string>);
  const report = new Engine(profile, catalog).labelReport(element);
  const labels = report.result.labelsByElementId();
  const anchors = report.result.anchorsByElementId();
  if (format === "text") {
    for (const [id, label] of Object.entries(labels)) {
      io.out(`${id}\t${label.value}\t${label.reference}\t${anchors[id] ?? ""}\n`);
    }
    for (const error of report.errors) {
      io.out(`${error.code}\t${error.element ?? ""}\t${error.message}\n`);
    }
  } else {
    const out: Record<string, { assignment: string; reference: string }> = {};
    for (const [id, label] of Object.entries(labels)) {
      out[id] = { assignment: label.value, reference: label.reference };
    }
    io.out(
      `${JSON.stringify({ labels: out, anchors, errors: report.errors }, null, 2)}\n`,
    );
  }
  return 0;
}

interface CarriedLabel {
  assignment?: string;
  reference?: string;
}

function foundRecord(value: unknown): CarriedLabel | undefined {
  if (typeof value === "string") return { assignment: value };
  if (!isObject(value)) return undefined;
  const record: CarriedLabel = {};
  if (value.assignment !== undefined) record.assignment = value.assignment as string;
  if (value.reference !== undefined) record.reference = value.reference as string;
  return Object.keys(record).length > 0 ? record : undefined;
}

/** The labels a tree carries on its elements: any element's `label` (a
 * string, or an `{assignment, reference}` object) or its
 * `kaleidl-assignment` / `kaleidl-reference` fields, keyed by id. */
function foundInTree(node: unknown, found: Record<string, CarriedLabel>): Record<string, CarriedLabel> {
  if (!isObject(node)) return found;
  const id = node.id;
  let record = foundRecord(node.label);
  if (
    record === undefined &&
    ("kaleidl-assignment" in node || "kaleidl-reference" in node)
  ) {
    const carried: Record<string, unknown> = {};
    if (node["kaleidl-assignment"] !== undefined) {
      carried.assignment = node["kaleidl-assignment"];
    }
    if (node["kaleidl-reference"] !== undefined) {
      carried.reference = node["kaleidl-reference"];
    }
    record = foundRecord(carried);
  }
  if (record !== undefined && typeof id === "string" && id !== "") found[id] = record;
  if (Array.isArray(node.children)) {
    for (const child of node.children) foundInTree(child, found);
  }
  return found;
}

/** A `{id: label}` map from `--labels`, each label a string or an
 * `{assignment, reference}` object. */
function foundFromMap(map: unknown): Record<string, CarriedLabel> {
  if (!isObject(map)) throw new Failure("a labels map is a JSON object");
  const found: Record<string, CarriedLabel> = {};
  for (const [id, value] of Object.entries(map)) {
    found[id] = foundRecord(value) ?? {};
  }
  return found;
}

interface DriftEntry {
  id: string;
  kind: "changed" | "missing" | "unexpected";
  found: CarriedLabel | null;
  expected: { assignment: string; reference: string } | null;
  provenance: {
    hierarchical: string | null;
    sequence_value: string | null;
    position: number | null;
    labeller_id: string | null;
  } | null;
}

function verifyEntry(
  kind: DriftEntry["kind"],
  id: string,
  found: CarriedLabel | null,
  expected: Label | null,
): DriftEntry {
  if (expected === null) {
    return { id, kind, found, expected: null, provenance: null };
  }
  const manifest = manifestEntry(expected);
  return {
    id,
    kind,
    found,
    expected: { assignment: expected.value, reference: expected.reference },
    provenance: {
      hierarchical: manifest.hierarchical,
      sequence_value: manifest.sequence_value,
      position: manifest.position,
      labeller_id: manifest.labeller_id,
    },
  };
}

function compareLabel(
  id: string,
  found: CarriedLabel | undefined,
  expected: Label | undefined,
  carried: boolean,
  drift: DriftEntry[],
): void {
  if (expected === undefined) {
    if (carried) drift.push(verifyEntry("unexpected", id, found ?? null, null));
  } else if (!carried) {
    drift.push(verifyEntry("missing", id, null, expected));
  } else if (
    found!.assignment !== expected.value ||
    (found!.reference !== undefined && found!.reference !== expected.reference)
  ) {
    drift.push(verifyEntry("changed", id, found!, expected));
  }
}

/** Every element whose carried label differs from what the profile
 * produces: changed (assignment or carried reference differs), missing
 * (the profile labels the element, the document carries no label) or
 * unexpected (the document carries a label the profile does not give). */
function verifyDrift(
  root: Record<string, unknown>,
  found: Record<string, CarriedLabel>,
  expected: Record<string, Label>,
): DriftEntry[] {
  const drift: DriftEntry[] = [];
  const seen = new Set<string>();
  walkIds(root, (id) => {
    if (seen.has(id)) return;
    seen.add(id);
    compareLabel(
      id,
      found[id],
      expected[id],
      Object.prototype.hasOwnProperty.call(found, id),
      drift,
    );
  });
  for (const id of Object.keys(found)) {
    if (!seen.has(id)) drift.push(verifyEntry("unexpected", id, found[id], null));
  }
  return drift;
}

function verifyLine(entry: DriftEntry): string {
  const provenance = entry.provenance ?? {
    hierarchical: null,
    sequence_value: null,
    position: null,
    labeller_id: null,
  };
  const found: CarriedLabel = entry.found ?? {};
  const expected: CarriedLabel = entry.expected ?? {};
  const text = (value: unknown) => (value === null || value === undefined ? "" : String(value));
  return [
    entry.kind,
    entry.id,
    `found=${text(found.assignment)}`,
    `expected=${text(expected.assignment)}`,
    `found_reference=${text(found.reference)}`,
    `expected_reference=${text(expected.reference)}`,
    `labeller=${text(provenance.labeller_id)}`,
    `hierarchical=${text(provenance.hierarchical)}`,
    `sequence_value=${text(provenance.sequence_value)}`,
    `position=${text(provenance.position)}`,
  ].join("\t");
}

async function verifyCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      labels: { type: "string" },
      catalog: { type: "string" },
      format: { type: "string" },
      compiled: { type: "boolean" },
      json: { type: "boolean" },
    },
    VERIFY_USAGE,
  );
  const [profilePath, documentPath] = positionals;
  if (!profilePath || !documentPath) throw usageFailure(VERIFY_USAGE);
  const formatOption = stringOption(values, "format", VERIFY_USAGE);
  if (formatOption !== undefined && values.json) throw usageFailure(VERIFY_USAGE);
  const format = formatOption ?? (values.json ? "json" : "text");
  if (!["text", "json"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected text, json)`,
      2,
    );
  }
  const catalogPath = stringOption(values, "catalog", VERIFY_USAGE);
  const labelsPath = stringOption(values, "labels", VERIFY_USAGE);
  const profile = await loadProfileArg(profilePath, Boolean(values.compiled));
  const document = readJson(documentPath);
  const root = documentRoot(document);
  const catalog =
    catalogPath === undefined ? {} : (readJson(catalogPath) as Record<string, string>);
  const expected = new Engine(profile, catalog).label(buildElement(root)).result.labelsByElementId();
  const found = labelsPath
    ? foundFromMap(readJson(labelsPath))
    : foundInTree(root, {});
  const checked = Object.keys(found).length;
  if (checked === 0) {
    throw new Failure(
      `no labels found in ${documentPath} (put label fields on the elements or pass --labels FILE)`,
      1,
    );
  }
  const drift = verifyDrift(root, found, expected);
  if (format === "json") {
    io.out(`${JSON.stringify({ ok: drift.length === 0, checked, drift })}\n`);
  } else if (drift.length === 0) {
    io.out(`ok\t${checked} labels\n`);
  } else {
    for (const entry of drift) io.out(`${verifyLine(entry)}\n`);
    io.out(`drift\t${drift.length} of ${checked} labels\n`);
  }
  return drift.length === 0 ? 0 : 1;
}

async function compileCommand(argv: string[], io: CliIo): Promise<number> {
  const { positionals } = parseCommand(argv, {}, COMPILE_USAGE);
  const [profilePath, outPath] = positionals;
  if (!profilePath) throw usageFailure(COMPILE_USAGE);
  const profile = await loadProfileArg(profilePath);
  const text = profileToCompiled(profile);
  if (outPath !== undefined) {
    fs.writeFileSync(outPath, text, "utf-8");
    io.out(`${outPath}\t${Buffer.byteLength(text, "utf8")} bytes\t${COMPILED_PROFILE_SCHEMA}\n`);
  } else {
    io.out(text.endsWith("\n") ? text : `${text}\n`);
  }
  return 0;
}

async function toLmlCommand(argv: string[], io: CliIo): Promise<number> {
  const { positionals } = parseCommand(argv, {}, TO_LML_USAGE);
  const profilePath = positionals[0];
  if (!profilePath) throw usageFailure(TO_LML_USAGE);
  const profile = await loadProfileArg(profilePath);
  const lml = profileToLml(profile);
  io.out(lml.endsWith("\n") ? lml : `${lml}\n`);
  return 0;
}

/** `kaleidl init <convention>` / `kaleidl init --flavor <id>`: write a
 * built-in profile source (LML by default, the YAML realization with
 * `--format yaml`) to `--out FILE` or stdout. */
async function initCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      flavor: { type: "string" },
      format: { type: "string" },
      out: { type: "string" },
    },
    INIT_USAGE,
  );
  const flavorId = stringOption(values, "flavor", INIT_USAGE);
  const formatOption = stringOption(values, "format", INIT_USAGE);
  const format = formatOption ?? "lml";
  if (!["lml", "yaml"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected lml, yaml)`,
      2,
    );
  }
  let entry: Convention | Flavor;
  if (flavorId !== undefined) {
    if (positionals.length > 0) {
      throw new Failure("init takes either a convention argument or --flavor, not both", 2);
    }
    const found = flavor(flavorId);
    if (found === undefined) {
      throw new Failure(
        `unknown flavor ${JSON.stringify(flavorId)} (valid flavors: ${flavors().map((candidate) => candidate.id).join(", ")})`,
        2,
      );
    }
    entry = found;
  } else {
    const conventionId = positionals[0];
    if (conventionId === undefined || positionals.length > 1) throw usageFailure(INIT_USAGE);
    const found = convention(conventionId);
    if (found === undefined) {
      throw new Failure(
        `unknown convention ${JSON.stringify(conventionId)} (valid conventions: ${conventions().map((candidate) => candidate.id).join(", ")})`,
        2,
      );
    }
    entry = found;
  }
  const source = format === "yaml" ? entry.yaml : entry.lml;
  const outPath = stringOption(values, "out", INIT_USAGE);
  if (outPath !== undefined) {
    fs.writeFileSync(outPath, source, "utf-8");
    io.out(`${outPath}\t${Buffer.byteLength(source, "utf8")} bytes\n`);
  } else {
    io.out(source.endsWith("\n") ? source : `${source}\n`);
  }
  return 0;
}

async function profileCommand(argv: string[], io: CliIo): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand === "list") return profileListCommand(rest, io);
  if (subcommand === undefined) throw usageFailure(PROFILE_USAGE);
  throw new Failure(
    `unknown profile subcommand ${JSON.stringify(subcommand)} (see \`kaleidl help\`)`,
    2,
  );
}

/** One catalogue field rendered for the text listing: whitespace runs
 * (the flavor definitions are multi-line) collapsed to single spaces,
 * so every entry stays on one tab-separated line. */
function catalogueField(text: string): string {
  return text.trim().split(/\s+/).join(" ");
}

/** `kaleidl profile list`: the convention catalogue by default, the
 * Metanorma flavor catalogue with `--flavors` — one
 * `id<TAB>title<TAB>description` line per entry, or a JSON array of
 * `{id, title, description}` entries in catalogue order. */
async function profileListCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      json: { type: "boolean" },
      conventions: { type: "boolean" },
      flavors: { type: "boolean" },
    },
    PROFILE_USAGE,
  );
  if (positionals.length > 0) throw usageFailure(PROFILE_USAGE);
  if (values.conventions && values.flavors) {
    throw new Failure("--conventions and --flavors are mutually exclusive", 2);
  }
  const catalogue = values.flavors ? flavors() : conventions();
  if (values.json) {
    const entries = catalogue.map(({ id, title, description }) => ({
      id,
      title,
      description,
    }));
    io.out(`${JSON.stringify(entries)}\n`);
  } else {
    for (const entry of catalogue) {
      io.out(
        `${entry.id}\t${catalogueField(entry.title)}\t${catalogueField(entry.description)}\n`,
      );
    }
  }
  return 0;
}

async function validateCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(argv, { json: { type: "boolean" } }, VALIDATE_USAGE);
  if (positionals.length === 0) throw usageFailure(VALIDATE_USAGE);
  const report: Record<string, { ok: boolean; instances?: number; error?: string }> = {};
  let status = 0;
  for (const profilePath of positionals) {
    try {
      const profile = await loadProfileArg(profilePath);
      const instances = Object.keys(profile.instances).length;
      report[profilePath] = { ok: true, instances };
      if (!values.json) io.out(`ok\t${profilePath}\t${instances} instances\n`);
    } catch (error) {
      status = 1;
      const message = error instanceof Error ? error.message : String(error);
      report[profilePath] = { ok: false, error: message };
      if (!values.json) io.err(`kaleidl: ${profilePath}: ${message}\n`);
    }
  }
  if (values.json) io.out(`${JSON.stringify(report)}\n`);
  return status;
}

async function lintCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      format: { type: "string" },
      json: { type: "boolean" },
      sarif: { type: "boolean" },
    },
    LINT_USAGE,
  );
  if (positionals.length === 0) throw usageFailure(LINT_USAGE);
  const formatOption = stringOption(values, "format", LINT_USAGE);
  if (formatOption !== undefined && (values.json || values.sarif)) throw usageFailure(LINT_USAGE);
  const format = formatOption ?? (values.sarif ? "sarif" : values.json ? "json" : "text");
  if (!["text", "json", "sarif"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected text, json, sarif)`,
      2,
    );
  }
  const findingsByPath: Record<string, Finding[]> = {};
  for (const profilePath of positionals) {
    findingsByPath[profilePath] = lint(await loadProfileArg(profilePath));
  }
  if (format === "json") {
    io.out(`${JSON.stringify(findingsByPath)}\n`);
  } else if (format === "sarif") {
    const { diagnosticsSarif } = await import("./sarif.js");
    const diagnostics = lintDiagnostics(Object.values(findingsByPath).flat());
    io.out(`${JSON.stringify(diagnosticsSarif(diagnostics), null, 2)}\n`);
  } else {
    for (const [profilePath, findings] of Object.entries(findingsByPath)) {
      if (findings.length === 0) {
        io.out(`${profilePath}\tok\t0 findings\n`);
      } else {
        for (const finding of findings) {
          io.out(
            `${profilePath}\t${finding.severity}\t${finding.code}\t${finding.instance ?? ""}\t${finding.message}\n`,
          );
        }
      }
    }
  }
  const hasError = Object.values(findingsByPath).some((findings) =>
    findings.some((finding) => finding.severity === "error"),
  );
  return hasError ? 1 : 0;
}

/** Reads newline-delimited lines from an async byte/string stream —
 * the MCP stdio framing (a chunk may split a line). */
async function* readLines(input: AsyncIterable<string | Buffer>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of input) {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf-8");
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      yield buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
    }
  }
  if (buffer.length > 0) yield buffer.replace(/\r$/, "");
}

/** The MCP stdio server (`kaleidl mcp`, kaleidl/kaleidl-ts#126): reads
 * newline-delimited JSON-RPC 2.0 messages from stdin until EOF and
 * writes each response line to stdout — stdout carries protocol
 * messages only; logs go to stderr. */
async function mcpCommand(argv: string[], io: CliIo): Promise<number> {
  const { positionals } = parseCommand(argv, {}, MCP_USAGE);
  if (positionals.length > 0) throw usageFailure(MCP_USAGE);
  const server = createMcpServer({
    version: packageVersion(),
    loadLml: (source) => profileLoaders().loadLml(source),
  });
  for await (const line of readLines(io.input ?? process.stdin)) {
    const response = await server.handleLine(line);
    if (response !== null) io.out(`${response}\n`);
  }
  return 0;
}

type DiffField = "assignment" | "reference" | "hierarchical" | "anchor";

interface DiffChange {
  element: string;
  field: DiffField;
  old: string | null;
  new: string | null;
}

/** The element ids of a result in plan (document) order: the ids of
 * the result's labels, first occurrence first. */
function orderedIds(result: Result): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const label of result) {
    const id = label.contentElement;
    if (typeof id === "string" && id !== "" && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function labelField(label: Label | undefined, field: Exclude<DiffField, "anchor">): string | null {
  if (label === undefined) return null;
  switch (field) {
    case "assignment":
      return label.value;
    case "reference":
      return label.reference;
    case "hierarchical":
      return label.hierarchical ?? null;
  }
}

/** The differing label fields and anchors per element id: elements in
 * the new profile's plan order, elements present only in the old
 * profile after them in the old profile's order; fields in the fixed
 * order assignment, reference, hierarchical, anchor; a side missing the
 * label (or, for anchor, an anchor) contributes null. */
function diffChanges(oldResult: Result, newResult: Result): DiffChange[] {
  const oldLabels = new Map(Object.entries(oldResult.labelsByElementId()));
  const newLabels = new Map(Object.entries(newResult.labelsByElementId()));
  const oldAnchors = new Map(Object.entries(oldResult.anchorsByElementId()));
  const newAnchors = new Map(Object.entries(newResult.anchorsByElementId()));
  const newIds = orderedIds(newResult);
  const seen = new Set(newIds);
  const ids = [
    ...newIds,
    ...orderedIds(oldResult).filter((id) => !seen.has(id)),
  ];
  const changes: DiffChange[] = [];
  for (const id of ids) {
    const compare = (field: DiffField, oldValue: string | null, newValue: string | null) => {
      if (oldValue !== newValue) {
        changes.push({ element: id, field, old: oldValue, new: newValue });
      }
    };
    compare(
      "assignment",
      labelField(oldLabels.get(id), "assignment"),
      labelField(newLabels.get(id), "assignment"),
    );
    compare(
      "reference",
      labelField(oldLabels.get(id), "reference"),
      labelField(newLabels.get(id), "reference"),
    );
    compare(
      "hierarchical",
      labelField(oldLabels.get(id), "hierarchical"),
      labelField(newLabels.get(id), "hierarchical"),
    );
    compare("anchor", oldAnchors.get(id) ?? null, newAnchors.get(id) ?? null);
  }
  return changes;
}

async function diffCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    { format: { type: "string" } },
    DIFF_USAGE,
  );
  const [oldProfilePath, newProfilePath, documentPath] = positionals;
  if (!oldProfilePath || !newProfilePath || !documentPath) throw usageFailure(DIFF_USAGE);
  const formatOption = stringOption(values, "format", DIFF_USAGE);
  const format = formatOption ?? "text";
  if (!["text", "json"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected text, json)`,
      2,
    );
  }
  const oldProfile = await loadProfileArg(oldProfilePath);
  const newProfile = await loadProfileArg(newProfilePath);
  const document = readJson(documentPath);
  const oldResult = new Engine(oldProfile).label(buildElement(documentRoot(document))).result;
  const newResult = new Engine(newProfile).label(buildElement(documentRoot(document))).result;
  const changes = diffChanges(oldResult, newResult);
  if (format === "json") {
    io.out(`${JSON.stringify({ changes })}\n`);
  } else {
    for (const change of changes) {
      io.out(
        `${change.element}\t${change.field}\t${change.old ?? ""}\t${change.new ?? ""}\n`,
      );
    }
  }
  return 0;
}

async function lintDocumentCommand(argv: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommand(
    argv,
    {
      format: { type: "string" },
      json: { type: "boolean" },
      sarif: { type: "boolean" },
    },
    LINT_DOCUMENT_USAGE,
  );
  const documentPath = positionals[0];
  if (!documentPath) throw usageFailure(LINT_DOCUMENT_USAGE);
  const formatOption = stringOption(values, "format", LINT_DOCUMENT_USAGE);
  if (formatOption !== undefined && (values.json || values.sarif)) {
    throw usageFailure(LINT_DOCUMENT_USAGE);
  }
  const format = formatOption ?? (values.sarif ? "sarif" : values.json ? "json" : "text");
  if (!["text", "json", "sarif"].includes(format)) {
    throw new Failure(
      `option --format: invalid value ${JSON.stringify(format)} (expected text, json, sarif)`,
      2,
    );
  }
  const element = buildElement(documentRoot(readJson(documentPath)));
  const findings = lintDocument(element);
  if (format === "json") {
    io.out(`${JSON.stringify(findings)}\n`);
  } else if (format === "sarif") {
    const { diagnosticsSarif } = await import("./sarif.js");
    const diagnostics = documentLintDiagnostics(findings);
    io.out(`${JSON.stringify(diagnosticsSarif(diagnostics), null, 2)}\n`);
  } else {
    for (const finding of findings) {
      io.out(
        `${finding.code}\t${finding.severity}\t${finding.element ?? ""}\t${finding.message}\n`,
      );
    }
  }
  return 0;
}

/** The LML language server (kaleidl/kaleidl-ts#124): serves LSP over
 * stdin/stdout (`--stdio` is the only transport and the default). Only
 * protocol frames are written to stdout; the server's logs go to stderr. */
async function lspCommand(argv: string[], io: CliIo): Promise<number> {
  const { positionals } = parseCommand(argv, { stdio: { type: "boolean" } }, LSP_USAGE);
  if (positionals.length > 0) throw usageFailure(LSP_USAGE);
  const loaders = profileLoaders();
  return serveLspStdio({
    input: process.stdin,
    output: process.stdout,
    log: (line) => io.err(`${line}\n`),
    loadLml: (source) => loaders.loadLml(source),
    loadLmlWithBase: (source, basePath) => loaders.loadLmlWithBase(source, basePath),
  });
}

/** The package version, read from the `package.json` next to the running
 * entry (`dist/cli.js` or `src/cli.ts` are both one directory down). */
function packageVersion(): string {
  const candidates: string[] = [];
  if (process.argv[1]) {
    try {
      const entry = fs.realpathSync(process.argv[1]);
      candidates.push(path.resolve(path.dirname(entry), "..", "package.json"));
      candidates.push(path.resolve(path.dirname(entry), "package.json"));
    } catch {
      // fall through to "unknown"
    }
  }
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(candidate, "utf-8"));
      if (isObject(pkg) && typeof pkg.version === "string") return pkg.version;
    } catch {
      // try the next candidate
    }
  }
  return "unknown";
}

function versionCommand(io: CliIo): number {
  const version = packageVersion();
  io.out(`kaleidl ${version} (engine ${version})\n`);
  return 0;
}

/** Runs the command line and returns the process exit status. */
export async function runCli(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const [command, ...rest] = argv;
  try {
    switch (command) {
      case "label":
        return await labelCommand(rest, io);
      case "label-report":
        return await labelReportCommand(rest, io);
      case "diff":
        return await diffCommand(rest, io);
      case "verify":
        return await verifyCommand(rest, io);
      case "compile":
        return await compileCommand(rest, io);
      case "to-lml":
        return await toLmlCommand(rest, io);
      case "init":
        return await initCommand(rest, io);
      case "profile":
        return await profileCommand(rest, io);
      case "validate":
        return await validateCommand(rest, io);
      case "lint":
        return await lintCommand(rest, io);
      case "lint-document":
        return await lintDocumentCommand(rest, io);
      case "mcp":
        return await mcpCommand(rest, io);
      case "lsp":
        return await lspCommand(rest, io);
      case "version":
      case "--version":
      case "-v":
        return versionCommand(io);
      case "help":
      case "--help":
      case "-h":
        io.out(USAGE);
        return 0;
      case undefined:
        throw new Failure("no command given (see `kaleidl help`)", 2);
      default:
        throw new Failure(`unknown command ${JSON.stringify(command)} (see \`kaleidl help\`)`, 2);
    }
  } catch (error) {
    if (error instanceof Failure) {
      io.err(`kaleidl: ${error.message}\n`);
      return error.status;
    }
    if (error instanceof Error) {
      io.err(`kaleidl: ${error.message}\n`);
      return 1;
    }
    io.err(`kaleidl: ${String(error)}\n`);
    return 1;
  }
}
