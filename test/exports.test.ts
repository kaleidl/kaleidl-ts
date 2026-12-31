/**
 * Direct coverage of two exports that were only exercised indirectly
 * (kaleidl/kaleidl-ts#79): `writeInstance`, the canonical LML of one
 * instance, and `validateProfileEntries`, the loader's validation pass.
 */
import { test } from "node:test";
import assert from "node:assert";
import {
  BUILTIN_SEQUENCE_SPECS,
  CONVENTIONS_SCHEMA,
  FLAVORS_SCHEMA,
  Instance,
  ParseError,
  ResolutionError,
  convention,
  conventions,
  flavor,
  flavors,
  validateProfileEntries,
  writeInstance,
} from "../src/index.js";
import { loadLml, loadLmlWithBase } from "../src/node.js";
import { remarkKaleidl } from "../src/remark.js";
import { createLspServer, loadProfileText, semanticTokens, type LspOutgoingMessage } from "../src/lsp.js";

const BUILTIN = Object.keys(BUILTIN_SEQUENCE_SPECS)[0];

test("the library entry exports the convention and flavor catalogues", () => {
  assert.equal(CONVENTIONS_SCHEMA, "kaleidl-conventions/1");
  assert.equal(FLAVORS_SCHEMA, "kaleidl-flavors/1");
  assert.equal(typeof conventions, "function");
  assert.equal(typeof convention, "function");
  assert.equal(typeof flavors, "function");
  assert.equal(typeof flavor, "function");
  assert.equal(conventions().length, 7);
  assert.equal(flavors().length, 36);
  assert.equal(convention("legal")?.id, "legal");
  assert.equal(flavor("iso")?.id, "iso");
  assert.equal(convention("nope"), undefined);
  assert.equal(flavor("nope"), undefined);
});

test("writeInstance writes the header, properties, refs, arrays and a prose definition", () => {
  const instance: Instance = {
    name: "clause_labeller",
    type: "Labeller",
    properties: {
      id: "clause_labeller",
      sequence: { ref: BUILTIN },
      template: [{ ref: "clause_template" }],
      definition: "Line one\nline two.",
      count: 3,
    },
  };
  assert.equal(
    writeInstance(instance),
    [
      "instance clause_labeller < Labeller {",
      '  id = "clause_labeller"',
      `  sequence = ref:(${BUILTIN})`,
      "  template = [ref:(clause_template)]",
      "  definition {",
      "Line one",
      "line two.",
      "  }",
      "  count = 3",
      "}",
    ].join("\n"),
  );
});

test("writeInstance refuses a non-integer number", () => {
  const instance: Instance = {
    name: "broken",
    type: "NumericSequence",
    properties: { step: 1.5 },
  };
  assert.throws(() => writeInstance(instance), /cannot serialize non-integer number/);
});

test("writeInstance output parses back and re-writes identically", async () => {
  const instance: Instance = {
    name: "plain",
    type: "NumericSequence",
    properties: { format: "decimal" },
  };
  const lml = `${writeInstance(instance)}\n`;
  const loaded = await loadLml(lml);
  assert.equal(writeInstance(loaded.instances["plain"]), writeInstance(instance));
});

test("validateProfileEntries accepts a profile whose refs resolve", () => {
  const entries: Instance[] = [
    { name: "a", type: "Labeller", properties: { sequence: { ref: "b" } } },
    { name: "b", type: "Labeller", properties: { sequence: { ref: BUILTIN } } },
  ];
  assert.doesNotThrow(() => validateProfileEntries(entries));
});

test("validateProfileEntries refuses a duplicate instance name", () => {
  const entries: Instance[] = [
    { name: "dup", type: "Labeller", properties: {} },
    { name: "dup", type: "Labeller", properties: {} },
  ];
  assert.throws(
    () => validateProfileEntries(entries),
    (err: unknown) => err instanceof ParseError && /duplicate instance name in profile: dup/.test(err.message),
  );
});

test("validateProfileEntries refuses an unknown model type", () => {
  const entries: Instance[] = [{ name: "x", type: "NotAModel", properties: {} }];
  assert.throws(
    () => validateProfileEntries(entries),
    (err: unknown) => err instanceof ParseError && /realizes unknown model "NotAModel"/.test(err.message),
  );
});

test("validateProfileEntries refuses an unresolved reference", () => {
  const entries: Instance[] = [
    { name: "a", type: "Labeller", properties: { sequence: { ref: "nowhere" } } },
  ];
  assert.throws(
    () => validateProfileEntries(entries),
    (err: unknown) =>
      err instanceof ResolutionError && /references undefined instance "nowhere"/.test(err.message),
  );
});

test("the remark export numbers a heading from a YAML profile source", () => {
  const transformer = remarkKaleidl({
    profile: [
      "schema: mn112/1",
      "instances:",
      "- name: DocumentContext",
      "  type: LabelContext",
      "  properties: { name: document }",
      "- name: ClauseTemplate",
      "  type: LabelTemplate",
      "  properties: { pattern: '{clause} %n' }",
      "- name: ClauseLabeller",
      "  type: Labeller",
      "  properties:",
      "    id: clause_labeller",
      "    sequence: {ref: DecimalNumericSequence}",
      "    context: {ref: DocumentContext}",
      '    type: "clause"',
      "    template: {ref: ClauseTemplate}",
    ].join("\n"),
  });
  const tree = {
    type: "root",
    children: [
      { type: "heading", depth: 1, children: [{ type: "text", value: "Scope" }] },
    ],
  };
  const result = transformer(tree);
  assert.equal(result.children?.[0].children?.[0].value, "Clause 1 Scope");
  assert.deepEqual(result.children?.[0].data?.kaleidl, {
    assignment: "Clause 1",
    reference: "Clause 1",
  });
});

test("the ./lsp entry exposes the language server factory and the LSP core", async () => {
  const sent: LspOutgoingMessage[] = [];
  const server = createLspServer({
    loadLml: (source) => loadLml(source),
    loadLmlWithBase: (source, basePath) => loadLmlWithBase(source, basePath),
    send: (message) => sent.push(message),
  });
  assert.equal(server.initialize().capabilities.documentFormattingProvider, true);

  const text = ['LabelContext "C" {', '  name = "c"', "}", ""].join("\n");
  const loaded = await loadProfileText(text);
  assert.equal(loaded.error, null);
  assert.ok(loaded.profile?.instances.C);
  assert.ok(semanticTokens(text).length > 0);
  await server.didOpen({ textDocument: { uri: "file:///c.lml", version: 1, text } });
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as { method?: string }).method, "textDocument/publishDiagnostics");
});
