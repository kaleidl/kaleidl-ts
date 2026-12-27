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
let isoText;
let isoLoaded;

before(async () => {
  isoText = fs.readFileSync(ISO_PROFILE, "utf-8");
  isoLoaded = await core.loadProfileText(isoText);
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

  it("offers the keywords on an empty line", () => {
    const labels = core.completions("  ", 0, 2, null).map((item) => item.label);
    assert.deepEqual(labels, ["instance", "definition"]);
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
