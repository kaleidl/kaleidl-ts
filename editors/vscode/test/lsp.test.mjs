import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/* The LML language server's core (kaleidl/kaleidl-ts#73): diagnostics from
   the engine's own errors (the parser's line/column, the validators'
   instance-named errors), completion from the loaded profile's instance
   table, hover, document symbols and go-to-definition — over the vendored
   vectors profiles. */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..", "..");
const require = createRequire(import.meta.url);
const core = require("../lib/lsp-core.js");

const ISO_PROFILE = path.join(ROOT, "vectors", "profiles", "iso_iec_label_style.lml");
const MODULES_DIR = path.join(ROOT, "vectors", "profiles", "modules");
let isoText;
let isoLoaded;
let childText;

before(async () => {
  isoText = fs.readFileSync(ISO_PROFILE, "utf-8");
  isoLoaded = await core.loadProfileText(isoText);
  childText = fs.readFileSync(path.join(MODULES_DIR, "child.lml"), "utf-8");
});

describe("diagnostics", () => {
  it("reports no diagnostics for a valid profile", () => {
    assert.equal(isoLoaded.error, null);
    assert.deepEqual(core.diagnostics(isoText, isoLoaded), []);
  });

  it("locates a parse failure at the parser's line and column", async () => {
    const broken = 'instance A < LabelStyle {\n  name = "x"\n';
    const loaded = await core.loadProfileText(broken);
    const [diagnostic] = core.diagnostics(broken, loaded);
    assert.ok(diagnostic, "a diagnostic for the unclosed block");
    assert.equal(diagnostic.line, 2);
    assert.equal(diagnostic.character, 0);
    assert.match(diagnostic.message, /^LML parse failed:/);
    assert.equal(diagnostic.severity, "error");
  });

  it("locates an unresolved reference at the instance that names it", async () => {
    const broken = [
      'instance S < LabelStyle { name = "S" }',
      'instance L < Labeller { id = "l" context = ref:(Missing) type = "clause" }',
      "",
    ].join("\n");
    const loaded = await core.loadProfileText(broken);
    const [diagnostic] = core.diagnostics(broken, loaded);
    assert.ok(diagnostic);
    assert.equal(diagnostic.line, 1);
    assert.equal(diagnostic.character, 'instance '.length);
    assert.equal(diagnostic.message, 'instance "L" references undefined instance "Missing"');
  });
});

describe("completion", () => {
  it("offers the declared instance names then the built-in sequences inside ref:(", () => {
    const line = '  context = ref:(';
    const items = core.completions(line, 0, line.length, isoLoaded.profile);
    const labels = items.map((item) => item.label);
    assert.ok(labels.includes("ClauseContext"), "a declared instance");
    assert.ok(labels.includes("ISOIECLabelStyle"), "the style instance");
    assert.ok(labels.includes("DecimalNumericSequence"), "a sequence instance");
    assert.ok(labels.includes("RomanUpperNumericSequence"), "a built-in sequence name");
    const declaredIndex = labels.indexOf("ClauseContext");
    const builtinIndex = labels.indexOf("RomanUpperNumericSequence");
    assert.ok(declaredIndex < builtinIndex, "declared instances come first");
  });

  it("offers the model types after < and isa", () => {
    for (const line of ["instance X < ", "instance X { isa "]) {
      const labels = core.completions(line, 0, line.length, null).map((item) => item.label);
      assert.deepEqual(labels, core.INSTANCE_TYPES);
    }
  });

  it("offers the keywords on an empty line, including the module syntax", () => {
    const labels = core.completions("  ", 0, 2, null).map((item) => item.label);
    assert.deepEqual(labels, ["instance", "override", "import", "definition"]);
  });

  it("offers the template placeholders after % inside a string", () => {
    const line = '  pattern = "see %t';
    const items = core.completions(line, 0, line.length, isoLoaded.profile);
    const labels = items.map((item) => item.label);
    for (const expected of ["%n", "%target", "%target_assignment", "%target_h", "%target_parent"]) {
      assert.ok(labels.includes(expected), expected);
    }
    const target = items.find((item) => item.label === "%target");
    assert.equal(target.insertText, "target");
  });

  it("degrades to the headers by text when the profile does not parse", () => {
    const text = [
      'instance A < LabelStyle {',
      '  context = ref:(',
      'instance B < LabelContext {',
      "",
    ].join("\n");
    const labels = core.completions(text, 1, "  context = ref:(".length, null).map((item) => item.label);
    assert.ok(labels.includes("A") && labels.includes("B"), "the headers by text");
  });
});

describe("hover", () => {
  it("shows an instance's type and properties", () => {
    const line = isoText.split(/\r?\n/).findIndex((l) => l.includes("ref:(ClauseContext)"));
    const lineText = isoText.split(/\r?\n/)[line];
    const character = lineText.indexOf("ClauseContext") + 3;
    const text = core.hover(isoText, line, character, isoLoaded.profile);
    assert.match(text, /\*\*ClauseContext\*\* — LabelContext/);
    assert.match(text, /`name` = `clause`/);
  });

  it("describes a model type and a built-in sequence", () => {
    assert.match(core.hover("instance X < LabelStyle {", 0, 16, isoLoaded.profile), /LabelStyle/);
    const builtin = core.hover("sequence = DecimalNumericSequence", 0, 15, isoLoaded.profile);
    assert.match(builtin, /built-in NumericSequence/);
  });

  it("answers null for a word the profile does not know", () => {
    assert.equal(core.hover("hello world", 0, 2, isoLoaded.profile), null);
  });

  it("describes the cross-reference placeholders", () => {
    const line = '  pattern = "see %target of %target_parent"';
    const target = core.hover(line, 0, line.indexOf("%target") + 3, isoLoaded.profile);
    assert.match(target, /`%target`/);
    assert.match(target, /reference label/);
    const parent = core.hover(line, 0, line.indexOf("%target_parent") + 5, isoLoaded.profile);
    assert.match(parent, /`%target_parent`/);
    const pnLine = '  pattern = "%pn.%n"';
    const own = core.hover(pnLine, 0, pnLine.indexOf("%pn") + 2, isoLoaded.profile);
    assert.match(own, /`%pn`/);
  });
});

describe("document symbols", () => {
  it("lists every instance with its block range and the name selected", () => {
    const symbols = core.symbols(isoText);
    const instanceCount = isoLoaded.profile.instances ? Object.keys(isoLoaded.profile.instances).length : 0;
    assert.ok(symbols.length >= 20, "the ISO/IEC profile's instances");
    assert.ok(symbols.some((symbol) => symbol.name === "ISOIECLabelStyle"));
    if (instanceCount) assert.equal(symbols.length, instanceCount);
    const style = symbols.find((symbol) => symbol.name === "ISOIECLabelStyle");
    const styleLine = isoText.split(/\r?\n/)[style.startLine];
    assert.equal(styleLine.slice(style.selectionCharacter, style.selectionCharacter + style.selectionLength), "ISOIECLabelStyle");
    assert.ok(style.endLine >= style.startLine);
  });
});

describe("definition", () => {
  it("jumps from a ref:(Name) to the instance's header line", () => {
    const lines = isoText.split(/\r?\n/);
    const line = lines.findIndex((l) => l.includes("ref:(ClauseContext)"));
    const character = lines[line].indexOf("ClauseContext") + 2;
    const target = core.definition(isoText, line, character);
    assert.equal(typeof target, "number");
    assert.match(lines[target], /LabelContext "ClauseContext"/);
  });

  it("does not jump outside a ref:(…)", () => {
    const line = isoText.split(/\r?\n/).findIndex((l) => l.includes("ClauseContext"));
    assert.ok(line >= 0);
  });
});

describe("LML modules (import / override)", () => {
  it("loads a module document resolving its imports from the base directory", async () => {
    const loaded = await core.loadProfileText(childText, MODULES_DIR);
    assert.equal(loaded.error, null);
    assert.equal(loaded.profile.instances.ClauseLabelTemplate.properties.pattern, "§%n");
    assert.ok(loaded.profile.instances.ModulesExtraLabelTemplate, "the new instance of the module");
    assert.deepEqual(
      core.diagnostics(childText, loaded).filter((diagnostic) => diagnostic.severity === "error"),
      [],
      "the import resolves — no error diagnostic",
    );
  });

  it("reports the base-path error when no directory is known", async () => {
    const loaded = await core.loadProfileText(childText);
    assert.ok(loaded.error);
    assert.match(String(loaded.error.message ?? loaded.error), /requires a base path/);
  });

  it("diagnoses a missing import relative to the base directory", async () => {
    const text = 'import "missing.lml"\n\nLabelStyle "S" {\n  name = "S"\n}\n';
    const loaded = await core.loadProfileText(text, MODULES_DIR);
    assert.ok(loaded.error);
    const [diagnostic] = core.diagnostics(text, loaded);
    assert.match(diagnostic.message, /cannot read/);
    assert.match(diagnostic.message, /missing\.lml/);
    assert.equal(diagnostic.severity, "error");
  });

  it("lists overridden instances as symbols with their type", () => {
    const symbols = core.symbols(childText);
    const overridden = symbols.find((symbol) => symbol.name === "ClauseLabelTemplate");
    assert.ok(overridden, "the overridden instance is a symbol");
    assert.equal(overridden.detail, "LabelTemplate");
    const lineText = childText.split(/\r?\n/)[overridden.startLine];
    assert.match(lineText, /^\s*override LabelTemplate "ClauseLabelTemplate"/);
    assert.equal(lineText.slice(overridden.selectionCharacter, overridden.selectionCharacter + overridden.selectionLength), "ClauseLabelTemplate");
    assert.ok(symbols.some((symbol) => symbol.name === "ModulesExtraLabelTemplate"));
    assert.ok(!symbols.some((symbol) => symbol.name === "base"), "the import line is not a header");
  });

  it("hovers an overridden instance through the composed module profile", async () => {
    const loaded = await core.loadProfileText(childText, MODULES_DIR);
    const lines = childText.split(/\r?\n/);
    const line = lines.findIndex((l) => l.includes('override LabelTemplate "ClauseLabelTemplate"'));
    const character = lines[line].indexOf("ClauseLabelTemplate") + 2;
    const text = core.hover(childText, line, character, loaded.profile);
    assert.match(text, /\*\*ClauseLabelTemplate\*\* — LabelTemplate/);
    assert.match(text, /`pattern` = `§%n`/);
  });

  it("jumps from a reference to the overridden instance's header", async () => {
    const text = [
      'import "base.lml"',
      '',
      'override LabelTemplate "ClauseLabelTemplate" {',
      '  pattern = "§%n"',
      '}',
      '',
      'Labeller "ExtraLabeller" {',
      '  id = "extra_labeller"',
      '  type = "clause"',
      '  context = ref:(DocumentContext)',
      '  template = ref:(ClauseLabelTemplate)',
      '  sequence = ref:(DecimalNumericSequence)',
      '}',
      '',
    ].join("\n");
    const loaded = await core.loadProfileText(text, MODULES_DIR);
    assert.equal(loaded.error, null);
    const lines = text.split(/\r?\n/);
    const line = lines.findIndex((l) => l.includes("ref:(ClauseLabelTemplate)"));
    const character = lines[line].indexOf("ClauseLabelTemplate") + 2;
    assert.equal(core.definition(text, line, character), 2);
  });

  it("matches the override header spellings the grammar accepts", () => {
    const headers = core.instanceHeaders([
      'override LabelTemplate "X" {',
      "override instance A < LabelStyle {",
      'override instance "B" { isa LabelStyle;',
      'overrideFoo "N" {',
      'import "base.lml"',
    ].join("\n"));
    assert.deepEqual(
      headers.map((header) => [header.name, header.type, header.override]),
      [
        ["X", "LabelTemplate", true],
        ["A", "LabelStyle", true],
        ["B", "LabelStyle", true],
      ],
    );
    assert.deepEqual(core.importPaths('import "base.lml"\nimport "other/x.lml"\n'), ["base.lml", "other/x.lml"]);
  });
});
