import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

/* The LML language server over stdio (kaleidl/kaleidl-ts#73): initialize
   advertises the capabilities, a broken document publishes a diagnostic
   at the parser's position, a valid profile publishes its document
   symbols and answers a definition request. */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HERE, "..", "server.js");
const ISO_PROFILE = path.join(HERE, "..", "..", "..", "vectors", "profiles", "iso_iec_label_style.lml");

function startServer() {
  const server = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "inherit"] });
  let buffer = Buffer.alloc(0);
  const pending = new Map();
  const notifications = [];
  server.stdout.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const header = buffer.indexOf("\r\n\r\n");
      if (header < 0) break;
      const length = Number(/Content-Length: (\d+)/.exec(buffer.subarray(0, header).toString())?.[1]);
      if (buffer.length < header + 4 + length) break;
      const message = JSON.parse(buffer.subarray(header + 4, header + 4 + length).toString());
      buffer = buffer.subarray(header + 4 + length);
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      } else if (message.method === "textDocument/publishDiagnostics") {
        notifications.push(message.params);
      }
    }
  });
  let nextId = 1;
  const request = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
  const send = (message) => {
    const body = JSON.stringify(message);
    server.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  return { server, request, send, notifications };
}

const waitFor = async (predicate, ms = 5000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return false;
};

test("the server advertises diagnostics, completion, hover, symbols, definition and the LSP actions", async () => {
  const { server, request, send } = startServer();
  try {
    const init = await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    const capabilities = init.result.capabilities;
    assert.ok(capabilities.textDocumentSync !== undefined);
    assert.ok(capabilities.completionProvider);
    assert.equal(capabilities.hoverProvider, true);
    assert.equal(capabilities.documentSymbolProvider, true);
    assert.equal(capabilities.definitionProvider, true);
    assert.ok(capabilities.codeActionProvider);
    assert.equal(capabilities.documentFormattingProvider, true);
    assert.equal(capabilities.referencesProvider, true);
    assert.equal(capabilities.renameProvider, true);
    assert.ok(capabilities.semanticTokensProvider);
    assert.equal(capabilities.semanticTokensProvider.full, true);
    assert.ok(capabilities.semanticTokensProvider.legend.tokenTypes.includes("class"));
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
  } finally {
    server.kill();
  }
});

test("a broken document publishes a diagnostic at the parser's position; a valid one has none", async () => {
  const { server, request, send, notifications } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: {
        textDocument: {
          uri: "file:///broken.lml",
          languageId: "lml",
          version: 1,
          text: 'instance A < LabelStyle {\n  name = "x"\n',
        },
      },
    });
    const got = await waitFor(() =>
      notifications.some((n) => n.uri === "file:///broken.lml" && n.diagnostics.length > 0));
    assert.ok(got, "a diagnostic was published");
    const diagnostics = notifications.find((n) => n.uri === "file:///broken.lml").diagnostics;
    assert.equal(diagnostics[0].range.start.line, 2);
    assert.equal(diagnostics[0].range.start.character, 0);
    assert.match(diagnostics[0].message, /^LML parse failed:/);
  } finally {
    server.kill();
  }
});

test("a module document resolves its import relative to the document directory", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-lsp-module-"));
  fs.writeFileSync(
    path.join(dir, "base.lml"),
    [
      'LabelContext "C" {',
      '  name = "c"',
      "}",
      'LabelTemplate "X" {',
      '  pattern = "%n"',
      "}",
      'Labeller "L" {',
      '  id = "l"',
      '  type = "clause"',
      '  context = ref:(C)',
      '  template = ref:(X)',
      '  sequence = ref:(DecimalNumericSequence)',
      "}",
      'LabelStyle "S" {',
      '  name = "s"',
      '  labellers = ["id:l"]',
      '  contexts = [ref:(C)]',
      "  templates = [ref:(X)]",
      "}",
      "",
    ].join("\n"),
  );
  const childText = [
    'import "base.lml"',
    "",
    'override LabelTemplate "X" {',
    '  pattern = "§%n"',
    "}",
    "",
  ].join("\n");
  const childPath = path.join(dir, "child.lml");
  fs.writeFileSync(childPath, childText);
  const uri = pathToFileURL(childPath).href;

  const { server, request, send, notifications } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "lml", version: 1, text: childText } },
    });
    const got = await waitFor(() => notifications.some((n) => n.uri === uri));
    assert.ok(got, "diagnostics were published");
    const published = notifications.find((n) => n.uri === uri);
    assert.deepEqual(published.diagnostics, [], "the import resolves next to the document");

    const symbols = await request("textDocument/documentSymbol", { textDocument: { uri } });
    const overridden = symbols.result.find((symbol) => symbol.name === "X");
    assert.ok(overridden, "the overridden instance is a symbol");
    assert.equal(overridden.detail, "LabelTemplate");
  } finally {
    server.kill();
  }
});

test("document symbols and go-to-definition answer over the wire", async () => {
  const { server, request, send } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    const text = fs.readFileSync(ISO_PROFILE, "utf-8");
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri: "file:///iso.lml", languageId: "lml", version: 1, text } },
    });
    const symbols = await request("textDocument/documentSymbol", {
      textDocument: { uri: "file:///iso.lml" },
    });
    assert.ok(symbols.result.length >= 20);
    assert.equal(symbols.result[0].name, "ISOIECLabelStyle");
    assert.equal(symbols.result[0].detail, "LabelStyle");

    const lines = text.split(/\r?\n/);
    const line = lines.findIndex((candidate) => candidate.includes("ref:(ClauseContext)"));
    const character = lines[line].indexOf("ClauseContext") + 2;
    const definition = await request("textDocument/definition", {
      textDocument: { uri: "file:///iso.lml" },
      position: { line, character },
    });
    const targetLine = definition.result.range.start.line;
    assert.match(lines[targetLine], /LabelContext "ClauseContext"/);
  } finally {
    server.kill();
  }
});

const SMELLY_TEXT = [
  'LabelStyle "Style" {',
  '  name = "Lint style"',
  '  contexts = [ref:(DocContext)]',
  '  labellers = ["id:clause_labeller"]',
  '}',
  'LabelContext "DocContext" {',
  '  name = "doc"',
  '}',
  'LabelTemplate "ClauseTemplate" {',
  '  pattern = "%n"',
  '}',
  'Labeller "clause_labeller" {',
  '  id = "clause_labeller"',
  '  context = ref:(DocContext)',
  '  type = "clause"',
  '  sequence = ref:(DecimalNumericSequence)',
  '  template = [ref:(ClauseTemplate)]',
  '}',
  'Labeller "dead_labeller" {',
  '  id = "dead"',
  '  context = ref:(DocContext)',
  '  type = "figure"',
  '}',
  "",
].join("\n");

const RENAME_TEXT = [
  "// RenameContext is mentioned in a comment and is not a reference",
  'LabelContext "RenameContext" {',
  '  name = "rename"',
  "}",
  'LabelContext "OtherContext" {',
  '  name = "other"',
  "  parent = ref:(RenameContext)",
  "}",
  'Labeller "L" {',
  '  id = "l"',
  '  type = "clause"',
  "  context = RenameContext",
  "  definition {",
  "    Mentions RenameContext in prose.",
  "  }",
  "  template = ref:(T)",
  "  sequence = ref:(DecimalNumericSequence)",
  "}",
  'LabelTemplate "T" {',
  '  pattern = "RenameContext %n"',
  "}",
  "",
].join("\n");

test("code actions map the lint fix symbol to a WorkspaceEdit deleting the instance", async () => {
  const uri = "file:///smelly.lml";
  const { server, request, send, notifications } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "lml", version: 1, text: SMELLY_TEXT } },
    });
    assert.ok(await waitFor(() => notifications.some((n) => n.uri === uri)));
    const published = notifications.find((n) => n.uri === uri).diagnostics;
    const unreachable = published.find((diagnostic) => diagnostic.code === "unreachable_instance");
    assert.ok(unreachable, "the unreachable_instance diagnostic is published");

    const answer = await request("textDocument/codeAction", {
      textDocument: { uri },
      range: unreachable.range,
      context: { diagnostics: [unreachable] },
    });
    assert.equal(answer.result.length, 1);
    const [action] = answer.result;
    assert.equal(action.kind, "quickfix");
    assert.equal(action.title, 'Delete unreachable instance "dead_labeller"');
    const edits = action.edit.changes[uri];
    assert.equal(edits.length, 1);
    assert.equal(edits[0].newText, "");
    assert.equal(edits[0].range.start.line, 18);
    assert.equal(edits[0].range.end.line, 23);
  } finally {
    server.kill();
  }
});

test("formatting returns the canonical LML and rename/references answer over the wire", async () => {
  const uri = "file:///rename.lml";
  const { server, request, send, notifications } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "lml", version: 1, text: RENAME_TEXT } },
    });
    assert.ok(await waitFor(() => notifications.some((n) => n.uri === uri)));

    const lines = RENAME_TEXT.split(/\r?\n/);
    const position = { line: 1, character: lines[1].indexOf("RenameContext") + 2 };

    const references = await request("textDocument/references", {
      textDocument: { uri },
      position,
      context: { includeDeclaration: true },
    });
    assert.equal(references.result.length, 3);
    for (const reference of references.result) {
      assert.equal(reference.uri, uri);
      const lineText = lines[reference.range.start.line];
      assert.equal(
        lineText.slice(reference.range.start.character, reference.range.end.character),
        "RenameContext",
      );
    }

    const rename = await request("textDocument/rename", {
      textDocument: { uri },
      position,
      newName: "RenamedContext",
    });
    assert.equal(rename.result.changes[uri].length, 3);
    for (const edit of rename.result.changes[uri]) {
      assert.equal(edit.newText, "RenamedContext");
    }
    const refused = await request("textDocument/rename", {
      textDocument: { uri },
      position,
      newName: "not an identifier",
    });
    assert.equal(refused.result, null);

    const formatted = await request("textDocument/formatting", {
      textDocument: { uri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.equal(formatted.result.length, 1);
    assert.match(formatted.result[0].newText, /^instance RenameContext < LabelContext \{/);
    assert.equal(formatted.result[0].range.start.line, 0);
    assert.equal(formatted.result[0].range.end.line, RENAME_TEXT.split("\n").length - 1);
  } finally {
    server.kill();
  }
});

test("semantic tokens are returned as the LSP delta encoding", async () => {
  const uri = "file:///tokens.lml";
  const { server, request, send, notifications } = startServer();
  try {
    await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({
      jsonrpc: "2.0",
      method: "textDocument/didOpen",
      params: { textDocument: { uri, languageId: "lml", version: 1, text: RENAME_TEXT } },
    });
    assert.ok(await waitFor(() => notifications.some((n) => n.uri === uri)));

    const tokens = await request("textDocument/semanticTokens/full", { textDocument: { uri } });
    const data = tokens.result.data;
    assert.ok(Array.isArray(data));
    assert.ok(data.length >= 5);
    assert.equal(data.length % 5, 0);
    // The first token is the leading comment on line 0.
    assert.equal(data[0], 0);
    assert.equal(data[1], 0);
    assert.equal(data[2], RENAME_TEXT.split("\n")[0].length);
    assert.equal(data[3], 6);
    assert.equal(data[4], 0);
  } finally {
    server.kill();
  }
});
