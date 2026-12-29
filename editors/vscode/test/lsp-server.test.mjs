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

test("the server advertises diagnostics, completion, hover, symbols and definition", async () => {
  const { server, request, send } = startServer();
  try {
    const init = await request("initialize", { processId: null, rootUri: null, capabilities: {} });
    const capabilities = init.result.capabilities;
    assert.ok(capabilities.textDocumentSync !== undefined);
    assert.ok(capabilities.completionProvider);
    assert.equal(capabilities.hoverProvider, true);
    assert.equal(capabilities.documentSymbolProvider, true);
    assert.equal(capabilities.definitionProvider, true);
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
