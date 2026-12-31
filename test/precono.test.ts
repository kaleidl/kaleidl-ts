/**
 * Precono (P4): diagnostics as API data and declared channels
 * (kaleidl/kaleidl-ts#102).
 *
 * A Kaleidl failure is a `precono.Diagnostic` carrying a stable
 * `KALEIDL_*` code declared by the `kaleidl` profile fragment
 * (`PRECONO_PROFILE` / `preconoProfile()` / `diagnosticFor(error)` /
 * `error.diagnostic`). Telemetry goes only to the declared channels of
 * that fragment (`kaleidl.profile`) through the installed channel
 * handler — a `NullHandler` by default, so the library prints nothing.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  APPLICABILITIES,
  CLASSIFICATIONS,
  LEVELS,
  SCHEMA_VERSION,
  Registry,
  diagnosticToJson,
  logEventToJson,
  parseFix,
  toSarif,
  validate,
  validateProfile,
  type Diagnostic,
  type LogEvent,
  type Level,
} from "precono";
import {
  ChannelLogger,
  Element,
  Engine,
  KaleidlError,
  NullHandler,
  PRECONO_CHANNELS,
  PRECONO_LEVELS,
  PRECONO_PROFILE,
  PRECONO_PROFILE_CHANNEL,
  PRECONO_SCHEMA_VERSION,
  PRECONO_SOURCE,
  ParseError,
  Profile,
  ResolutionError,
  SequenceExhaustedError,
  channelHandler,
  channelLogger,
  diagnosticFor,
  diagnosticForDocumentFinding,
  diagnosticForFinding,
  documentLintDiagnostics,
  labelErrorDiagnostic,
  labelErrorDiagnostics,
  lint,
  lintDiagnostics,
  lintDocument,
  loadProfile,
  log,
  logProfileLoaded,
  preconoChannels,
  preconoProfile,
  setChannelHandler,
  withChannelHandler,
} from "../src/index.js";
import { diagnosticsSarif, lintSarif } from "../src/sarif.js";
import { loadProfile as loadProfilePath } from "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

const CODES = [
  "KALEIDL_ERROR",
  "KALEIDL_PARSE_ERROR",
  "KALEIDL_RESOLUTION_ERROR",
  "KALEIDL_SEQUENCE_EXHAUSTED",
  "KALEIDL_UNREACHABLE_INSTANCE",
  "KALEIDL_CONTEXT_WITHOUT_LABELLER",
  "KALEIDL_LABELLER_WITHOUT_TEMPLATE",
  "KALEIDL_DUPLICATE_LABELLER_ID",
  "KALEIDL_SEQUENCE_SHADOWS_BUILTIN",
  "KALEIDL_MISSING_ELEMENT_ID",
  "KALEIDL_DUPLICATE_ELEMENT_ID",
  "KALEIDL_SELF_TARGET",
  "KALEIDL_DANGLING_TARGET",
];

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

/** A real channel sink: records every LogEvent it receives. */
class RecordingHandler {
  events: LogEvent[] = [];

  handle(event: LogEvent): void {
    this.events.push(event);
  }
}

beforeEach(() => {
  setChannelHandler(null);
});

function assertValidDiagnostic(diagnostic: Diagnostic): void {
  const json = diagnosticToJson(diagnostic);
  assert.deepEqual(validate("diagnostic", json), [], `diagnostic schema: ${JSON.stringify(json)}`);
  const registry = new Registry([preconoProfile()]);
  assert.deepEqual(registry.validate("diagnostic", json), [], `diagnostic registry: ${JSON.stringify(json)}`);
}

test("the profile fragment validates and declares the codes and the channel", () => {
  assert.equal(PRECONO_SCHEMA_VERSION, SCHEMA_VERSION);
  assert.deepEqual(PRECONO_LEVELS, LEVELS);
  const profile = preconoProfile();
  assert.deepEqual(validateProfile(profile), []);
  assert.deepEqual(validateProfile(PRECONO_PROFILE), []);
  assert.equal(profile.profile, "kaleidl");
  assert.equal(profile.source, PRECONO_SOURCE);
  assert.equal(profile.schema_version, SCHEMA_VERSION);
  assert.deepEqual(profile.code_prefixes, ["KALEIDL_"]);
  assert.deepEqual(Object.keys(profile.codes), CODES);
  for (const code of CODES) {
    const entry = profile.codes[code];
    assert.equal(entry.source, "kaleidl", code);
    assert.equal(typeof entry.summary, "string", code);
    assert.match(entry.summary, /\S/, code);
    assert.ok(entry.default_severity === "error" || entry.default_severity === "warning", code);
  }
  assert.deepEqual(preconoChannels(), profile.channels);
  assert.deepEqual(
    profile.channels.map((channel) => channel.name),
    ["kaleidl.profile"],
  );
  const channel = profile.channels[0];
  assert.equal(channel.level, "info");
  assert.equal(channel.source, "kaleidl");
  assert.equal(channel.classification, "internal");
  assert.deepEqual(validate("channel", channel), []);
  assert.deepEqual(PRECONO_CHANNELS, profile.channels);
  assert.equal(PRECONO_PROFILE_CHANNEL, "kaleidl.profile");

  // Precono 0.1.2: the profile declares a classification on the channel
  // and the extensions (kaleidl/kaleidl-ts#107).
  assert.ok(CLASSIFICATIONS.includes(channel.classification!));
  for (const [key, expected] of [
    ["kaleidl.instance", "public"],
    ["kaleidl.element", "public"],
    ["kaleidl.path", "internal"],
  ] as const) {
    const extension = profile.extensions[key];
    assert.ok(extension, key);
    assert.equal(extension.classification, expected, key);
    assert.ok(CLASSIFICATIONS.includes(extension.classification!), key);
  }

  const registry = new Registry([profile]);
  assert.deepEqual(registry.sources(), ["kaleidl"]);
  assert.deepEqual(Object.keys(registry.codes()), CODES);
  assert.deepEqual(registry.channels(), profile.channels);
  assert.ok(registry.extensions()["kaleidl.instance"]);
  assert.ok(registry.extensions()["kaleidl.element"]);

  // The document lint codes and the kaleidl.element extension
  // (kaleidl/kaleidl-rs#136).
  for (const [code, severity] of [
    ["KALEIDL_MISSING_ELEMENT_ID", "warning"],
    ["KALEIDL_DUPLICATE_ELEMENT_ID", "error"],
    ["KALEIDL_SELF_TARGET", "error"],
    ["KALEIDL_DANGLING_TARGET", "error"],
  ] as const) {
    assert.equal(profile.codes[code].default_severity, severity, code);
  }
  assert.deepEqual(profile.extensions["kaleidl.element"], {
    type: "string",
    description: profile.extensions["kaleidl.element"].description,
    applies_to: ["Diagnostic"],
    classification: "public",
  });
});

test("the exposed profile is a copy the host cannot corrupt", () => {
  const profile = preconoProfile();
  delete profile.codes.KALEIDL_ERROR;
  profile.channels.length = 0;
  assert.deepEqual(Object.keys(PRECONO_PROFILE.codes), CODES);
  assert.deepEqual(
    PRECONO_CHANNELS.map((channel) => channel.name),
    ["kaleidl.profile"],
  );
  assert.deepEqual(validateProfile(preconoProfile()), []);
});

test("each error class maps to its KALEIDL_* diagnostic", () => {
  const cases: [KaleidlError, string][] = [
    [new KaleidlError("something went wrong"), "KALEIDL_ERROR"],
    [new ParseError("something went wrong"), "KALEIDL_PARSE_ERROR"],
    [new ResolutionError("something went wrong"), "KALEIDL_RESOLUTION_ERROR"],
    [new SequenceExhaustedError("something went wrong"), "KALEIDL_SEQUENCE_EXHAUSTED"],
  ];
  for (const [error, code] of cases) {
    const diagnostic = diagnosticFor(error);
    assert.equal(diagnostic.code, code);
    assert.equal(diagnostic.severity, "error");
    assert.equal(diagnostic.source, "kaleidl");
    assert.equal(diagnostic.message, "something went wrong");
    assert.equal(diagnostic.schema_version, SCHEMA_VERSION);
    assert.equal(diagnostic.classification, "public");
    assert.ok(CLASSIFICATIONS.includes(diagnostic.classification!));
    assert.equal(diagnostic.fix, undefined);
    assert.deepEqual(diagnostic.unmapped, {});
    assert.deepEqual(error.diagnostic, diagnostic);
    assertValidDiagnostic(diagnostic);
  }
  // A non-Kaleidl failure falls back to KALEIDL_ERROR.
  const plain = diagnosticFor(new Error("borrowed"));
  assert.equal(plain.code, "KALEIDL_ERROR");
  assert.equal(plain.message, "borrowed");
});

test("a loader failure maps to its diagnostic through the API", async () => {
  let parseError: unknown;
  try {
    loadProfile("not: [valid");
  } catch (error) {
    parseError = error;
  }
  assert.ok(parseError instanceof ParseError, "the YAML failure is a ParseError");
  const parseDiagnostic = (parseError as ParseError).diagnostic;
  assert.equal(parseDiagnostic.code, "KALEIDL_PARSE_ERROR");
  assert.equal(parseDiagnostic.message, (parseError as ParseError).message);
  assertValidDiagnostic(parseDiagnostic);

  let resolutionError: unknown;
  try {
    loadProfile(
      [
        "schema: mn112/1",
        "instances:",
        "- name: a",
        "  type: Labeller",
        "  properties:",
        "    sequence: {ref: nowhere}",
        "",
      ].join("\n"),
    );
  } catch (error) {
    resolutionError = error;
  }
  assert.ok(resolutionError instanceof ResolutionError, "the unresolved ref is a ResolutionError");
  const resolutionDiagnostic = (resolutionError as ResolutionError).diagnostic;
  assert.equal(resolutionDiagnostic.code, "KALEIDL_RESOLUTION_ERROR");
  assert.equal(resolutionDiagnostic.message, (resolutionError as ResolutionError).message);
  assertValidDiagnostic(resolutionDiagnostic);

  const { loadLml } = await import("../src/node.js");
  let lmlError: unknown;
  try {
    await loadLml('instance "Doc" {\n  name = "document"\n}\n');
  } catch (error) {
    lmlError = error;
  }
  assert.ok(lmlError instanceof ParseError, "the LML failure is a ParseError");
  assert.equal((lmlError as ParseError).diagnostic.code, "KALEIDL_PARSE_ERROR");
  assertValidDiagnostic((lmlError as ParseError).diagnostic);
});

test("lint findings map to their declared codes", () => {
  const findings = lint(loadProfile(SMELLY));
  const diagnostics = lintDiagnostics(findings);
  assert.equal(diagnostics.length, findings.length);
  for (let i = 0; i < findings.length; i += 1) {
    const finding = findings[i];
    const diagnostic = diagnostics[i];
    assert.deepEqual(diagnostic, diagnosticForFinding(finding));
    assert.equal(diagnostic.source, "kaleidl");
    assert.equal(diagnostic.message, finding.message);
    assert.equal(diagnostic.severity, finding.severity);
    assert.equal(diagnostic.classification, "public");
    assert.equal(diagnostic.metadata?.["kaleidl.instance"], finding.instance);
    assertValidDiagnostic(diagnostic);
  }
  const codes = diagnostics.map((diagnostic) => diagnostic.code);
  for (const expected of [
    "KALEIDL_UNREACHABLE_INSTANCE",
    "KALEIDL_CONTEXT_WITHOUT_LABELLER",
    "KALEIDL_LABELLER_WITHOUT_TEMPLATE",
    "KALEIDL_DUPLICATE_LABELLER_ID",
    "KALEIDL_SEQUENCE_SHADOWS_BUILTIN",
  ]) {
    assert.ok(codes.includes(expected), `${expected} in ${JSON.stringify(codes)}`);
  }
});

test("an unreachable-instance diagnostic carries a validated delete fix", () => {
  const findings = lint(loadProfile(SMELLY));
  const diagnostics = lintDiagnostics(findings);
  const unreachable = diagnostics.filter(
    (diagnostic) => diagnostic.code === "KALEIDL_UNREACHABLE_INSTANCE",
  );
  assert.ok(unreachable.length > 0, "the smelly profile has unreachable instances");
  for (const diagnostic of unreachable) {
    const instance = diagnostic.metadata?.["kaleidl.instance"];
    assert.equal(typeof instance, "string");
    assert.ok(diagnostic.fix, `${instance} has a fix`);
    // The fix is validated by the SDK's parseFix in its wire (JSON) form.
    const parsed = parseFix(diagnosticToJson(diagnostic).fix);
    assert.equal(parsed.applicability, "safe");
    assert.ok(APPLICABILITIES.includes(parsed.applicability));
    assert.equal(parsed.confidence, 0.9);
    assert.match(parsed.rationale ?? "", /is not reachable from the label style/);
    assert.equal(parsed.edits.length, 1);
    // An abstract Location: the instance name as its symbol, no span.
    assert.deepEqual(parsed.edits[0].location, { symbol: instance, unmapped: {} });
    assert.equal("range" in parsed.edits[0].location, false);
    assert.equal("artifact" in parsed.edits[0].location, false);
    // No replacement: the edit deletes the instance.
    assert.equal("replacement" in parsed.edits[0], false);
    assert.deepEqual(parsed.links, ["https://www.precono.org/docs/"]);
    assertValidDiagnostic(diagnostic);
  }
  // Every other check has no single deterministic edit.
  for (const diagnostic of diagnostics) {
    if (diagnostic.code !== "KALEIDL_UNREACHABLE_INSTANCE") {
      assert.equal(diagnostic.fix, undefined, diagnostic.code);
    }
  }
  // A context without a labeller is a warning with no fix.
  const finding = findings.find((candidate) => candidate.code === "unreachable_instance")!;
  assert.equal(diagnosticForFinding(finding).fix?.edits[0].location.symbol, finding.instance);
});

test("an event carries the most restrictive classification the profile declares", () => {
  const recording = new RecordingHandler();
  // A channel with no declared classification floors at public.
  const logger = new ChannelLogger(
    [
      { name: "kaleidl.profile", level: "info", source: "kaleidl", classification: "internal" },
      { name: "kaleidl.test", level: "info", source: "kaleidl" },
    ],
    recording,
  );
  const plain = logger.log("kaleidl.test", "info", "plain");
  assert.equal(plain?.classification, "public");
  // An extension attribute the profile declares as internal lifts the
  // event to internal; an undeclared attribute leaves the floor.
  const withPath = logger.log("kaleidl.test", "info", "path", { "kaleidl.path": "p.lml" });
  assert.equal(withPath?.classification, "internal");
  const withInstance = logger.log("kaleidl.test", "info", "instance", {
    "kaleidl.instance": "Clause",
  });
  assert.equal(withInstance?.classification, "public");
  // The channel's declared classification is the floor.
  const onProfile = logger.log("kaleidl.profile", "info", "loaded", { path: "p.lml" });
  assert.equal(onProfile?.classification, "internal");
  for (const event of [plain, withPath, withInstance, onProfile]) {
    assert.ok(event);
    assert.deepEqual(validate("log_event", logEventToJson(event)), []);
    assert.deepEqual(new Registry([preconoProfile()]).validate("log_event", logEventToJson(event)), []);
  }
  assert.deepEqual(
    recording.events.map((event) => event.classification),
    ["public", "internal", "public", "internal"],
  );
});

test("the channel logger filters by declaration and declared level", () => {
  const recording = new RecordingHandler();
  const logger = new ChannelLogger(PRECONO_CHANNELS, recording);

  assert.deepEqual(logger.channelNames(), ["kaleidl.profile"]);
  assert.equal(logger.declared("kaleidl.profile"), true);
  assert.equal(logger.declared("kaleidl.other"), false);

  const emitted = logger.log("kaleidl.profile", "info", "loaded", { path: "p.lml" });
  assert.ok(emitted, "a declared channel at its declared level emits");
  assert.equal(emitted.channel, "kaleidl.profile");
  assert.equal(emitted.level, "info");
  assert.equal(emitted.message, "loaded");
  assert.equal(emitted.classification, "internal");
  assert.ok(CLASSIFICATIONS.includes(emitted.classification!));
  assert.deepEqual(emitted.attributes, { path: "p.lml" });
  assert.equal(emitted.schema_version, SCHEMA_VERSION);
  assert.match(emitted.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  assert.deepEqual(validate("log_event", logEventToJson(emitted)), []);
  const registry = new Registry([preconoProfile()]);
  assert.deepEqual(registry.validate("log_event", logEventToJson(emitted)), []);

  // Above the declared minimum emits too.
  assert.ok(logger.log("kaleidl.profile", "warn", "louder"));
  // Below the declared minimum is dropped.
  assert.equal(logger.log("kaleidl.profile", "debug", "quiet"), null);
  assert.equal(logger.log("kaleidl.profile", "trace", "quieter"), null);
  // An undeclared channel is dropped even at the highest level.
  assert.equal(logger.log("kaleidl.other", "fatal", "unknown"), null);
  // An unknown level is dropped.
  assert.equal(logger.log("kaleidl.profile", "noisy" as Level, "unknown"), null);

  assert.equal(recording.events.length, 2);
  assert.equal(recording.events[0].level, "info");
  assert.equal(recording.events[1].level, "warn");

  // The default (null) handler discards every event and builds none.
  const silent = new ChannelLogger();
  assert.ok(silent.handler instanceof NullHandler);
  assert.equal(silent.log("kaleidl.profile", "fatal", "dropped"), null);
  assert.equal(LEVELS.includes("info"), true);
});

test("nothing is emitted until a host installs a handler", () => {
  assert.ok(channelHandler() instanceof NullHandler);
  assert.equal(log("kaleidl.profile", "fatal", "silent"), null);
  assert.ok(channelLogger().handler instanceof NullHandler);

  const handler = new RecordingHandler();
  assert.equal(setChannelHandler(handler), handler);
  assert.equal(channelHandler(), handler);
  const emitted = log("kaleidl.profile", "info", "manual");
  assert.ok(emitted);
  assert.equal(handler.events.length, 1);

  // withChannelHandler scopes a handler and restores the previous one.
  const scoped = new RecordingHandler();
  const inside = withChannelHandler(scoped, () => log("kaleidl.profile", "warn", "scoped"));
  assert.ok(inside);
  assert.equal(scoped.events.length, 1);
  assert.equal(handler.events.length, 1, "the outer handler is restored");
  assert.equal(channelHandler(), handler);

  assert.equal(setChannelHandler(null), channelHandler());
  assert.ok(channelHandler() instanceof NullHandler);
  assert.equal(log("kaleidl.profile", "fatal", "silent again"), null);
});

test("profile loading emits on the declared channel to the installed handler", async () => {
  const pathName = path.join(VECTORS, "profiles", "iso_iec_label_style.yaml");
  const handler = new RecordingHandler();
  setChannelHandler(handler);
  const profile = await loadProfilePath(pathName);

  assert.equal(handler.events.length, 1);
  const event = handler.events[0];
  assert.equal(event.channel, "kaleidl.profile");
  assert.equal(event.level, "info");
  assert.equal(event.message, "Loaded profile");
  assert.equal(event.classification, "internal");
  assert.equal(event.attributes?.path, pathName);
  assert.equal(event.attributes?.instances, Object.keys(profile.instances).length);
  assert.deepEqual(validate("log_event", logEventToJson(event)), []);
  const registry = new Registry([preconoProfile()]);
  assert.deepEqual(registry.validate("log_event", logEventToJson(event)), []);

  // The LML realization emits the same event.
  handler.events.length = 0;
  const lmlPath = path.join(VECTORS, "profiles", "iso_iec_label_style.lml");
  const lmlProfile = await loadProfilePath(lmlPath);
  assert.equal(handler.events.length, 1);
  assert.equal(handler.events[0].attributes?.path, lmlPath);
  assert.equal(handler.events[0].attributes?.instances, Object.keys(lmlProfile.instances).length);

  // Nothing is emitted (and nothing printed) without a handler.
  setChannelHandler(null);
  await loadProfilePath(pathName);
  assert.equal(logProfileLoaded("p.lml", 1), null);
});

test("a failed profile load emits no profile event", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-precono-"));
  const bad = path.join(dir, "bad.yaml");
  fs.writeFileSync(bad, "not: [valid", "utf8");
  const handler = new RecordingHandler();
  setChannelHandler(handler);
  await assert.rejects(loadProfilePath(bad), ParseError);
  assert.deepEqual(handler.events, []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a sequence failure maps to KALEIDL_SEQUENCE_EXHAUSTED through the engine", () => {
  const profile = new Profile({
    Style: {
      name: "Style",
      type: "LabelStyle",
      properties: {
        name: "s",
        labellers: ["id:l"],
        contexts: [{ ref: "C" }],
        templates: [{ ref: "T" }],
        sequences: [{ ref: "S" }],
      },
    },
    C: { name: "C", type: "LabelContext", properties: { name: "clause" } },
    T: { name: "T", type: "LabelTemplate", properties: { pattern: "%n" } },
    S: {
      name: "S",
      type: "CharacterSequence",
      properties: { characters: ["A", "B"], expansion_rule: "none" },
    },
    L: {
      name: "L",
      type: "Labeller",
      properties: {
        id: "l",
        type: "clause",
        context: { ref: "C" },
        sequence: { ref: "S" },
        template: { ref: "T" },
      },
    },
  });
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "C",
    children: [1, 2, 3].map(
      (n) => new Element({ type: "clause", id: `c${n}` }),
    ),
  });
  let failure: unknown;
  try {
    new Engine(profile).label(tree);
  } catch (error) {
    failure = error;
  }
  assert.ok(failure instanceof SequenceExhaustedError, "the third clause exhausts the sequence");
  assert.equal((failure as SequenceExhaustedError).diagnostic.code, "KALEIDL_SEQUENCE_EXHAUSTED");
  assertValidDiagnostic((failure as SequenceExhaustedError).diagnostic);
});

test("lint diagnostics project to SARIF through the SDK's toSarif", () => {
  const profile = loadProfile(SMELLY);
  const findings = lint(profile);
  const diagnostics = lintDiagnostics(findings);
  const sarif = lintSarif(profile);

  // The projection is the SDK's, over the same payload.
  assert.deepEqual(
    sarif,
    toSarif({ schema_version: PRECONO_SCHEMA_VERSION, diagnostics: diagnostics.map(diagnosticToJson) }),
  );
  assert.deepEqual(lintSarif(findings), sarif);
  assert.deepEqual(diagnosticsSarif(diagnostics), sarif);

  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
  const runs = sarif.runs as Array<Record<string, any>>;
  assert.equal(runs.length, 1);
  const results = runs[0].results as Array<Record<string, any>>;
  assert.equal(results.length, findings.length);
  assert.deepEqual(
    results.map((result) => result.ruleId),
    diagnostics.map((diagnostic) => diagnostic.code),
  );
  for (let i = 0; i < results.length; i += 1) {
    assert.equal(results[i].message.text, diagnostics[i].message);
    assert.equal(
      results[i].level,
      diagnostics[i].severity === "error"
        ? "error"
        : diagnostics[i].severity === "warning"
          ? "warning"
          : "note",
    );
    assert.ok(results[i].partialFingerprints["precono/v1"], "the SDK's content key");
    // Abstract symbol locations carry no artifact, so no SARIF region.
    assert.equal(results[i].locations, undefined);
  }
  const rules = runs[0].tool.driver.rules as Array<Record<string, any>>;
  assert.deepEqual(
    rules.map((rule) => rule.id),
    [...new Set(diagnostics.map((diagnostic) => diagnostic.code))],
  );
  assert.ok(rules.some((rule) => rule.id === "KALEIDL_UNREACHABLE_INSTANCE"));
});

test("the SARIF projection validates the fixes and accepts a clean profile", () => {
  const smelly = lintDiagnostics(lint(loadProfile(SMELLY)));
  // A diagnostics payload whose fix breaks the schema is rejected by the
  // SDK's parser (parseDiagnostic -> parseFix), not by hand-rolled checks.
  const broken = JSON.parse(JSON.stringify(smelly.map(diagnosticToJson)));
  const withFix = broken.find((diagnostic: Record<string, any>) => diagnostic.fix !== undefined);
  assert.ok(withFix, "the smelly profile has a fixed diagnostic");
  withFix.fix.applicability = "automatic";
  assert.throws(() => diagnosticsSarif(broken), /applicability|validation/i);

  // A profile with no findings projects to an empty result list.
  const clean = new Profile({
    Style: {
      name: "Style",
      type: "LabelStyle",
      properties: {
        name: "clean",
        contexts: [{ ref: "DocContext" }],
        labellers: ["id:clause_labeller"],
        sequences: [{ ref: "OutlineSequence" }],
        templates: [{ ref: "ClauseTemplate" }],
      },
    },
    DocContext: { name: "DocContext", type: "LabelContext", properties: { name: "document" } },
    ClauseTemplate: {
      name: "ClauseTemplate",
      type: "LabelTemplate",
      properties: { pattern: "%n" },
    },
    OutlineSequence: {
      name: "OutlineSequence",
      type: "NumericSequence",
      properties: { format: "decimal" },
    },
    clause_labeller: {
      name: "clause_labeller",
      type: "Labeller",
      properties: {
        id: "clause_labeller",
        context: { ref: "DocContext" },
        type: "clause",
        sequence: { ref: "OutlineSequence" },
        template: [{ ref: "ClauseTemplate" }],
      },
    },
  });
  assert.deepEqual(lint(clean), []);
  const sarif = lintSarif(clean);
  const runs = sarif.runs as Array<Record<string, any>>;
  assert.deepEqual(runs[0].results, []);
  assert.deepEqual(runs[0].tool.driver.rules, []);
  assert.deepEqual(diagnosticsSarif([]), toSarif({ schema_version: PRECONO_SCHEMA_VERSION, diagnostics: [] }));
});

test("document lint findings map to their declared codes and kaleidl.element", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    children: [
      new Element({ type: "clause" }),
      new Element({ type: "clause", id: "a", target: "a" }),
      new Element({ type: "clause", id: "a" }),
      new Element({ type: "clause", id: "b", target: "nowhere" }),
    ],
  });
  const findings = lintDocument(tree);
  const diagnostics = documentLintDiagnostics(findings);
  assert.equal(diagnostics.length, findings.length);
  assert.deepEqual(diagnostics, findings.map(diagnosticForDocumentFinding));
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.code),
    [
      "KALEIDL_MISSING_ELEMENT_ID",
      "KALEIDL_SELF_TARGET",
      "KALEIDL_DUPLICATE_ELEMENT_ID",
      "KALEIDL_DANGLING_TARGET",
    ],
  );
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.severity),
    ["warning", "error", "error", "error"],
  );
  for (let i = 0; i < findings.length; i += 1) {
    const finding = findings[i];
    const diagnostic = diagnostics[i];
    assert.equal(diagnostic.source, "kaleidl");
    assert.equal(diagnostic.message, finding.message);
    assert.equal(diagnostic.classification, "public");
    assert.equal(
      diagnostic.metadata?.["kaleidl.element"] ?? null,
      finding.element,
      finding.code,
    );
    assert.equal(diagnostic.fix, undefined);
    assertValidDiagnostic(diagnostic);
  }
  // A clean document produces no diagnostics and an empty SARIF result list.
  assert.deepEqual(documentLintDiagnostics(lintDocument(new Element({ type: "doc", id: "d" }))), []);
  const sarif = diagnosticsSarif(diagnostics);
  const runs = sarif.runs as Array<Record<string, any>>;
  assert.deepEqual(
    runs[0].results.map((result: Record<string, any>) => result.ruleId),
    diagnostics.map((diagnostic) => diagnostic.code),
  );
  assert.equal(runs[0].results[0].level, "warning");
  assert.equal(runs[0].results[1].level, "error");
});

test("label report errors map to diagnostics with the kaleidl.element extension", () => {
  const errors = [
    {
      element: "bad",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'template "%target" uses %target but the element has no target',
    },
    { element: null, code: "KALEIDL_SEQUENCE_EXHAUSTED", message: "exhausted" },
  ];
  const diagnostics = labelErrorDiagnostics(errors);
  assert.deepEqual(diagnostics, errors.map(labelErrorDiagnostic));
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.code),
    ["KALEIDL_RESOLUTION_ERROR", "KALEIDL_SEQUENCE_EXHAUSTED"],
  );
  for (let i = 0; i < errors.length; i += 1) {
    assert.equal(diagnostics[i].severity, "error");
    assert.equal(diagnostics[i].source, "kaleidl");
    assert.equal(diagnostics[i].message, errors[i].message);
    assert.equal(diagnostics[i].classification, "public");
    assert.equal(diagnostics[i].metadata?.["kaleidl.element"] ?? null, errors[i].element);
    assertValidDiagnostic(diagnostics[i]);
  }
  const sarif = diagnosticsSarif(diagnostics);
  const runs = sarif.runs as Array<Record<string, any>>;
  assert.deepEqual(
    runs[0].results.map((result: Record<string, any>) => result.ruleId),
    ["KALEIDL_RESOLUTION_ERROR", "KALEIDL_SEQUENCE_EXHAUSTED"],
  );
});
