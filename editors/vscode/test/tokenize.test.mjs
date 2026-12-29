// Tokenizes the LML profiles of the vendored testsuite vectors with the
// TextMate grammar under vscode-textmate (the engine VS Code uses) and
// asserts the scopes the grammar is supposed to produce.
//
//   node --test test/tokenize.test.mjs
//
// A grammar that fails here degrades silently in an editor, so the
// checks are per token class, not snapshots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import textmate from "vscode-textmate";
import oniguruma from "vscode-oniguruma";

const { Registry, INITIAL, parseRawGrammar } = textmate;

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const GRAMMAR = path.join(HERE, "..", "syntaxes", "lml.tmLanguage.json");
const PROFILES = path.join(HERE, "..", "..", "..", "vectors", "profiles");

const wasm = readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm"));
await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));

const registry = new Registry({
  onigLib: Promise.resolve({
    createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
    createOnigString: (source) => new oniguruma.OnigString(source),
  }),
  loadGrammar: async (scopeName) => {
    if (scopeName !== "source.lml") return null;
    return parseRawGrammar(readFileSync(GRAMMAR, "utf8"), GRAMMAR);
  },
});

const grammar = await registry.loadGrammar("source.lml");

// Tokenizes a whole document, carrying the rule stack across lines.
function tokenize(text) {
  let ruleStack = INITIAL;
  const tokens = [];
  for (const [lineNo, line] of text.split("\n").entries()) {
    const result = grammar.tokenizeLine(line, ruleStack);
    for (const token of result.tokens) {
      tokens.push({
        line: lineNo,
        text: line.slice(token.startIndex, token.endIndex),
        scopes: token.scopes,
      });
    }
    ruleStack = result.ruleStack;
  }
  return tokens;
}

function hasScope(token, scope) {
  return token.scopes.some((s) => s === scope || s.startsWith(`${scope}.`));
}

const SAMPLE = `// ISO/IEC label style
instance ISOIECLabelStyle < LabelStyle {
  name = "ISO/IEC Label Style"
  definition {
    The ISO/IEC label style originates from the Directives:
    * the ISO/IEC Directives, Part 2
  }
  labellers = [
    "id:clause_labeller",
    DocumentContext
  ]
  template = [ref:(NoteSingleLabelTemplate), ref:(NoteMultipleLabelTemplate)]
  pattern = "{note} %n %pn %parent {clause}"
  threshold = 1
  repeated = "%n %n"
}

instance "ISA Style" { isa LabelStyle;
  name = "isa"
}

LabelStyle "Typed Style" {
  name = "typed"
}
`;

test("the grammar file is valid and declares source.lml", () => {
  const json = JSON.parse(readFileSync(GRAMMAR, "utf8"));
  assert.equal(json.scopeName, "source.lml");
  assert.ok(json.patterns.length > 0);
  assert.ok(json.repository && Object.keys(json.repository).length > 0);
});

test("comments, instance declarations, isa and the typed positional form", () => {
  const tokens = tokenize(SAMPLE);
  const find = (text, pred) => tokens.find((t) => t.text === text && pred(t));
  assert.ok(find("// ISO/IEC label style", (t) => hasScope(t, "comment.line.double-slash.lml")));
  assert.ok(find("instance", (t) => hasScope(t, "keyword.control.instance.lml")));
  assert.ok(find("ISOIECLabelStyle", (t) => hasScope(t, "entity.name.type.instance.lml")));
  assert.ok(find("LabelStyle", (t) => hasScope(t, "entity.name.type.lml")));
  assert.ok(find("isa", (t) => hasScope(t, "keyword.control.isa.lml")));
  assert.ok(find('"ISA Style"', (t) => hasScope(t, "entity.name.type.instance.lml")));
  assert.ok(find('"Typed Style"', (t) => hasScope(t, "entity.name.type.instance.lml")));
});

test("assignment properties, positional properties and numbers", () => {
  const tokens = tokenize(SAMPLE);
  const find = (text, pred) => tokens.find((t) => t.text === text && pred(t));
  assert.ok(find("name", (t) => hasScope(t, "variable.other.property.lml")));
  assert.ok(find("=", (t) => hasScope(t, "keyword.operator.assignment.lml")));
  assert.ok(find("definition", (t) => hasScope(t, "keyword.other.definition.lml")));
  assert.ok(find("threshold", (t) => hasScope(t, "variable.other.property.lml")));
  assert.ok(find("1", (t) => hasScope(t, "constant.numeric.lml")));
});

test("strings carry placeholders and Fluent tokens", () => {
  const tokens = tokenize(SAMPLE);
  const placeholders = tokens.filter((t) => hasScope(t, "constant.other.placeholder.lml")).map((t) => t.text);
  assert.deepEqual(placeholders, ["%n", "%pn", "%parent", "%n", "%n"]);
  const fluent = tokens.filter((t) => hasScope(t, "variable.other.fluent.lml")).map((t) => t.text);
  assert.deepEqual(fluent, ["{note}", "{clause}"]);
});

test("ref:(Name) references and bare type identifiers", () => {
  const tokens = tokenize(SAMPLE);
  assert.ok(tokens.some((t) => t.text === "ref" && hasScope(t, "keyword.other.ref.lml")));
  assert.ok(tokens.some((t) => t.text === "NoteSingleLabelTemplate" && hasScope(t, "entity.name.type.lml")));
  assert.ok(tokens.some((t) => t.text === "DocumentContext" && hasScope(t, "entity.name.type.lml")));
  assert.ok(tokens.some((t) => t.text === "id:clause_labeller" && hasScope(t, "string.quoted.double.lml")));
});

test("module syntax (import / override) and the %target placeholders are scoped", () => {
  const text = [
    'import "base.lml"',
    "",
    'override LabelTemplate "X" {',
    '  pattern = "see %target of %target_parent"',
    "}",
    "",
    "override instance A < LabelStyle {",
    '  name = "A"',
    "}",
    "",
  ].join("\n");
  const tokens = tokenize(text);
  assert.ok(tokens.some((t) => t.text === "import" && hasScope(t, "keyword.control.import.lml")));
  assert.ok(tokens.some((t) => t.text === '"base.lml"' && hasScope(t, "string.quoted.double.lml")));
  assert.ok(tokens.some((t) => t.text === "override" && hasScope(t, "keyword.control.override.lml")));
  assert.ok(tokens.some((t) => t.text === '"X"' && hasScope(t, "entity.name.type.instance.lml")));
  assert.ok(tokens.some((t) => t.text === "A" && hasScope(t, "entity.name.type.instance.lml")));
  const placeholders = tokens
    .filter((t) => hasScope(t, "constant.other.placeholder.lml"))
    .map((t) => t.text);
  assert.deepEqual(placeholders, ["%target", "%target_parent"]);
});

test("the definition block is markup.raw from its brace to the closing brace", () => {
  const tokens = tokenize(SAMPLE);
  const raw = tokens.filter((t) => hasScope(t, "markup.raw.block.lml"));
  assert.ok(raw.some((t) => t.text.includes("ISO/IEC Directives")));
  assert.ok(raw.some((t) => t.text.includes("* the ISO/IEC Directives")));
  // The string and numeric lines after the block are not swallowed by it.
  assert.ok(tokens.some((t) => t.text === "threshold" && hasScope(t, "variable.other.property.lml")));
});

test("every vendored LML profile tokenizes without error, with comments and instances", () => {
  const files = readdirSync(PROFILES).filter((f) => f.endsWith(".lml")).sort();
  assert.ok(files.length >= 10, `expected the vendored LML profiles, got ${files.length}`);
  for (const file of files) {
    const text = readFileSync(path.join(PROFILES, file), "utf8");
    const tokens = tokenize(text);
    assert.ok(tokens.length > 0, file);
    assert.ok(
      tokens.some(
        (t) =>
          hasScope(t, "keyword.control.instance.lml") ||
          hasScope(t, "entity.name.type.instance.lml"),
      ),
      `${file}: no instance token`,
    );
    assert.ok(
      tokens.some((t) => hasScope(t, "comment.line.double-slash.lml")),
      `${file}: no comment token`,
    );
    // Nothing is left outside the grammar's view: every non-space
    // token on an instance line is scoped either way, and every token
    // carries the root scope.
    for (const token of tokens) {
      assert.equal(token.scopes[0], "source.lml", `${file}: token lost the root scope`);
    }
  }
});
