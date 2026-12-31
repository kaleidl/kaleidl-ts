/**
 * The `kaleidl lsp` language server (kaleidl/kaleidl-ts#124): the CLI
 * subcommand spoken to over stdio (Content-Length framed JSON-RPC) —
 * initialize capabilities, diagnostics on open/change, formatting,
 * completion, hover, document symbols, definition, code actions,
 * references, rename, semantic tokens, shutdown/exit — plus the
 * `kaleidl/lsp` module surface the embedded server and the VS Code
 * extension share.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { pathToFileURL } from "node:url";
import {
  createLspServer,
  loadLml,
  loadLmlWithBase,
  loadProfileText,
  instanceHeaders,
  semanticTokens,
  type LspOutgoingMessage,
} from "../src/lsp.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const CLI = path.join(ROOT, "src", "cli.ts");
const ISO_PROFILE = path.join(ROOT, "vectors", "profiles", "iso_iec_label_style.lml");

interface ServerMessage {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
}

interface RunningServer {
  request(method: string, params?: unknown): Promise<ServerMessage>;
  notify(method: string, params?: unknown): void;
  notifications: { method: string; params: any }[];
  diagnosticsFor(uri: string): any[] | undefined;
  junk(): string;
  stderr(): string;
  waitFor(predicate: () => boolean, ms?: number): Promise<boolean>;
  exit(): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  shutdown(): Promise<void>;
  close(): void;
}

/** Spawns `kaleidl lsp --stdio` and speaks LSP over its pipes. */
function startServer(args: string[] = ["lsp", "--stdio"]): RunningServer {
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ["--experimental-strip-types", "--import", "tsx", CLI, ...args],
    { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] },
  );
  let buffer = Buffer.alloc(0);
  let junkText = "";
  let stderrText = "";
  const pending = new Map<number, (message: ServerMessage) => void>();
  const notifications: { method: string; params: any }[] = [];
  let nextId = 1;
  let exitResolve: (value: { code: number | null; signal: NodeJS.Signals | null }) => void =
    () => {};
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      exitResolve = resolve;
    },
  );
  child.on("exit", (code, signal) => exitResolve({ code, signal }));
  child.stderr.on("data", (chunk: Buffer) => {
    stderrText += chunk.toString("utf8");
  });
  const looksLikeFrame = (text: string): boolean => {
    const lower = text.toLowerCase();
    return "content-length: ".startsWith(lower) || lower.startsWith("content-length:");
  };
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) {
        const newline = buffer.indexOf("\n");
        if (newline >= 0) {
          const line = buffer.subarray(0, newline + 1).toString("utf8");
          if (!/^content-length:/i.test(line)) {
            junkText += line;
            buffer = buffer.subarray(newline + 1);
            continue;
          }
        } else if (buffer.length > 0 && !looksLikeFrame(buffer.toString("ascii"))) {
          // Stray text on stdout without a line break: record and drop it.
          junkText += buffer.toString("utf8");
          buffer = Buffer.alloc(0);
        }
        break;
      }
      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const match = /content-length:\s*(\d+)/i.exec(header);
      if (!match) {
        junkText += header;
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      if (buffer.length < headerEnd + 4 + length) break;
      const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
      buffer = buffer.subarray(headerEnd + 4 + length);
      let message: ServerMessage;
      try {
        message = JSON.parse(body);
      } catch {
        junkText += body;
        continue;
      }
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      } else if (typeof message.method === "string") {
        notifications.push({ method: message.method, params: message.params });
      }
    }
  });
  const send = (message: unknown): void => {
    const body = JSON.stringify(message);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  };
  return {
    request(method, params) {
      return new Promise<ServerMessage>((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        send({ jsonrpc: "2.0", id, method, params });
      });
    },
    notify(method, params) {
      send({ jsonrpc: "2.0", method, params });
    },
    notifications,
    diagnosticsFor(uri) {
      const found = notifications.filter(
        (notification) =>
          notification.method === "textDocument/publishDiagnostics" &&
          notification.params?.uri === uri,
      );
      return found.length > 0 ? found[found.length - 1].params.diagnostics : undefined;
    },
    junk() {
      return junkText;
    },
    stderr() {
      return stderrText;
    },
    async waitFor(predicate, ms = 5000) {
      const start = Date.now();
      while (Date.now() - start < ms) {
        if (predicate()) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    },
    exit() {
      return exited;
    },
    async shutdown() {
      await this.request("shutdown");
      this.notify("exit");
    },
    close() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

async function initialize(server: RunningServer): Promise<ServerMessage> {
  const initialized = await server.request("initialize", {
    processId: null,
    rootUri: null,
    capabilities: {},
  });
  server.notify("initialized", {});
  return initialized;
}

function openDocument(server: RunningServer, uri: string, text: string): void {
  server.notify("textDocument/didOpen", {
    textDocument: { uri, languageId: "lml", version: 1, text },
  });
}

const SMELLY_LML = [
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
  '',
].join("\n");

const RENAME_LML = [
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

test("kaleidl lsp advertises its capabilities and exits 0 on shutdown/exit", async () => {
  const server = startServer();
  try {
    const initialized = await initialize(server);
    const capabilities = initialized.result.capabilities;
    assert.equal(capabilities.textDocumentSync, 2, "incremental document sync");
    assert.deepEqual(capabilities.completionProvider.triggerCharacters, [
      "(",
      ":",
      " ",
      "<",
      "=",
      "%",
    ]);
    assert.equal(capabilities.hoverProvider, true);
    assert.equal(capabilities.documentSymbolProvider, true);
    assert.equal(capabilities.definitionProvider, true);
    assert.deepEqual(capabilities.codeActionProvider.codeActionKinds, ["quickfix"]);
    assert.equal(capabilities.documentFormattingProvider, true);
    assert.equal(capabilities.referencesProvider, true);
    assert.equal(capabilities.renameProvider, true);
    assert.equal(capabilities.semanticTokensProvider.full, true);
    for (const tokenType of ["class", "type", "property", "keyword", "macro", "parameter", "comment", "number"]) {
      assert.ok(
        capabilities.semanticTokensProvider.legend.tokenTypes.includes(tokenType),
        tokenType,
      );
    }
    const shutdown = await server.request("shutdown");
    assert.equal(shutdown.result, null);
    server.notify("exit");
    const exited = await server.exit();
    assert.equal(exited.code, 0);
    assert.equal(server.junk(), "", "stdout carried only protocol frames");
    assert.equal(server.stderr(), "", "no logs on a clean session");
  } finally {
    server.close();
  }
});

test("exit without shutdown exits 1 and usage errors exit 2", async () => {
  const server = startServer();
  try {
    await initialize(server);
    server.notify("exit");
    const exited = await server.exit();
    assert.equal(exited.code, 1);
    assert.equal(server.junk(), "");
  } finally {
    server.close();
  }

  const bad = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--import", "tsx", CLI, "lsp", "extra"],
    { cwd: ROOT, encoding: "utf-8" },
  );
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /usage: kaleidl lsp \[--stdio\]/);
  assert.equal(bad.stdout, "");
});

test("didOpen publishes diagnostics for a valid profile, a parse failure and a change", async () => {
  const server = startServer();
  try {
    await initialize(server);
    const isoText = fs.readFileSync(ISO_PROFILE, "utf-8");
    openDocument(server, "file:///iso.lml", isoText);
    assert.ok(
      await server.waitFor(() => server.diagnosticsFor("file:///iso.lml") !== undefined),
      "diagnostics published for the valid profile",
    );
    assert.deepEqual(server.diagnosticsFor("file:///iso.lml"), []);

    const broken = 'instance A < LabelStyle {\n  name = "x"\n';
    openDocument(server, "file:///broken.lml", broken);
    assert.ok(
      await server.waitFor(
        () =>
          server.diagnosticsFor("file:///broken.lml") !== undefined &&
          server.diagnosticsFor("file:///broken.lml")!.length > 0,
      ),
      "a diagnostic was published",
    );
    const [parseFailure] = server.diagnosticsFor("file:///broken.lml")!;
    assert.equal(parseFailure.range.start.line, 2);
    assert.equal(parseFailure.range.start.character, 0);
    assert.match(parseFailure.message, /^LML parse failed:/);
    assert.equal(parseFailure.severity, 1, "error severity");
    assert.equal(parseFailure.source, "kaleidl");

    // An incremental edit appending the closing brace fixes the document.
    const before = server.notifications.filter(
      (notification) =>
        notification.method === "textDocument/publishDiagnostics" &&
        notification.params?.uri === "file:///broken.lml",
    ).length;
    server.notify("textDocument/didChange", {
      textDocument: { uri: "file:///broken.lml", version: 2 },
      contentChanges: [
        { range: { start: { line: 2, character: 0 }, end: { line: 2, character: 0 } }, text: "}" },
      ],
    });
    assert.ok(
      await server.waitFor(
        () =>
          server.notifications.filter(
            (notification) =>
              notification.method === "textDocument/publishDiagnostics" &&
              notification.params?.uri === "file:///broken.lml",
          ).length > before,
      ),
      "diagnostics republished after the change",
    );
    assert.deepEqual(server.diagnosticsFor("file:///broken.lml"), []);

    // A validator error is located at the instance it names.
    const unresolved = [
      'instance S < LabelStyle { name = "S" }',
      'instance L < Labeller { id = "l" context = ref:(Missing) type = "clause" }',
      "",
    ].join("\n");
    openDocument(server, "file:///unresolved.lml", unresolved);
    assert.ok(
      await server.waitFor(
        () =>
          server.diagnosticsFor("file:///unresolved.lml") !== undefined &&
          server.diagnosticsFor("file:///unresolved.lml")!.length > 0,
      ),
      "the unresolved reference is reported",
    );
    const [unresolvedDiagnostic] = server.diagnosticsFor("file:///unresolved.lml")!;
    assert.equal(unresolvedDiagnostic.range.start.line, 1);
    assert.equal(unresolvedDiagnostic.range.start.character, "instance ".length);
    assert.equal(
      unresolvedDiagnostic.message,
      'instance "L" references undefined instance "Missing"',
    );

    await server.shutdown();
    assert.equal((await server.exit()).code, 0);
  } finally {
    server.close();
  }
});

test("completion, hover, document symbols, definition and semantic tokens answer over the wire", async () => {
  const server = startServer();
  try {
    await initialize(server);
    const isoText = fs.readFileSync(ISO_PROFILE, "utf-8");
    const lines = isoText.split(/\r?\n/);
    const uri = "file:///iso.lml";
    openDocument(server, uri, isoText);
    assert.ok(await server.waitFor(() => server.diagnosticsFor(uri) !== undefined));

    // Completion inside ref:( offers the declared instances then the built-ins.
    const refLine = lines.findIndex((line) => line.includes("ref:(ClauseContext)"));
    const refLineText = lines[refLine];
    const completion = await server.request("textDocument/completion", {
      textDocument: { uri },
      position: { line: refLine, character: refLineText.indexOf("ref:(") + "ref:(".length },
    });
    const completionLabels: string[] = completion.result.map((item: any) => item.label);
    assert.ok(completionLabels.includes("ClauseContext"), "a declared instance");
    assert.ok(completionLabels.includes("ISOIECLabelStyle"), "the style instance");
    assert.ok(completionLabels.includes("DecimalNumericSequence"), "a built-in sequence");
    assert.ok(
      completionLabels.indexOf("ClauseContext") < completionLabels.indexOf("DecimalNumericSequence"),
    );
    const builtinItem = completion.result.find(
      (item: any) => item.label === "DecimalNumericSequence",
    );
    assert.equal(builtinItem.detail, "built-in sequence");

    // Hover on an instance reference shows its type and properties.
    const hover = await server.request("textDocument/hover", {
      textDocument: { uri },
      position: {
        line: refLine,
        character: refLineText.indexOf("ClauseContext") + 3,
      },
    });
    assert.equal(hover.result.contents.kind, "markdown");
    assert.match(hover.result.contents.value, /\*\*ClauseContext\*\* — LabelContext/);
    assert.match(hover.result.contents.value, /`name` = `clause`/);

    // Document symbols list every instance with its header selection.
    const symbols = await server.request("textDocument/documentSymbol", {
      textDocument: { uri },
    });
    assert.ok(symbols.result.length >= 20);
    assert.equal(symbols.result[0].name, "ISOIECLabelStyle");
    assert.equal(symbols.result[0].detail, "LabelStyle");

    // Definition jumps from ref:(ClauseContext) to the instance's header.
    const definition = await server.request("textDocument/definition", {
      textDocument: { uri },
      position: {
        line: refLine,
        character: refLineText.indexOf("ClauseContext") + 2,
      },
    });
    const targetLine = definition.result.range.start.line;
    assert.match(lines[targetLine], /LabelContext "ClauseContext"/);

    // Semantic tokens: the delta-encoded array starts with the comment on line 0.
    const tokens = await server.request("textDocument/semanticTokens/full", {
      textDocument: { uri },
    });
    const data: number[] = tokens.result.data;
    assert.ok(Array.isArray(data) && data.length >= 5);
    assert.equal(data.length % 5, 0);
    assert.equal(data[0], 0);
    assert.equal(data[1], 0);
    assert.equal(data[2], lines[0].length);
    assert.equal(data[3], 6, "comment token type index");
    assert.equal(data[4], 0);

    await server.shutdown();
    assert.equal((await server.exit()).code, 0);
    assert.equal(server.junk(), "");
  } finally {
    server.close();
  }
});

test("code actions map the lint fix to a WorkspaceEdit; formatting returns canonical LML", async () => {
  const server = startServer();
  try {
    await initialize(server);
    const smellyUri = "file:///smelly.lml";
    openDocument(server, smellyUri, SMELLY_LML);
    assert.ok(await server.waitFor(() => server.diagnosticsFor(smellyUri) !== undefined));
    const published = server.diagnosticsFor(smellyUri)!;
    const unreachable = published.find((diagnostic: any) => diagnostic.code === "unreachable_instance");
    assert.ok(unreachable, "the unreachable_instance diagnostic is published");

    const actions = await server.request("textDocument/codeAction", {
      textDocument: { uri: smellyUri },
      range: unreachable.range,
      context: { diagnostics: [unreachable] },
    });
    assert.equal(actions.result.length, 1);
    const [action] = actions.result;
    assert.equal(action.kind, "quickfix");
    assert.equal(action.title, 'Delete unreachable instance "dead_labeller"');
    const edits = action.edit.changes[smellyUri];
    assert.equal(edits.length, 1);
    assert.equal(edits[0].newText, "");
    assert.equal(edits[0].range.start.line, 18);
    assert.equal(edits[0].range.start.character, 0);
    assert.equal(edits[0].range.end.line, 23);
    assert.equal(edits[0].range.end.character, 0);

    const moduleUri = pathToFileURL(
      path.join(ROOT, "vectors", "profiles", "modules", "child.lml"),
    ).href;
    const childText = fs.readFileSync(
      path.join(ROOT, "vectors", "profiles", "modules", "child.lml"),
      "utf-8",
    );
    openDocument(server, moduleUri, childText);
    assert.ok(await server.waitFor(() => server.diagnosticsFor(moduleUri) !== undefined));
    assert.deepEqual(
      server.diagnosticsFor(moduleUri)!.filter((diagnostic: any) => diagnostic.severity === 1),
      [],
      "the module import resolves next to the document",
    );
    const moduleFormatted = await server.request("textDocument/formatting", {
      textDocument: { uri: moduleUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.deepEqual(moduleFormatted.result, [], "a module document is not flattened");

    const renameDocUri = "file:///rename.lml";
    openDocument(server, renameDocUri, RENAME_LML);
    assert.ok(await server.waitFor(() => server.diagnosticsFor(renameDocUri) !== undefined));
    const formatted = await server.request("textDocument/formatting", {
      textDocument: { uri: renameDocUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.equal(formatted.result.length, 1);
    assert.match(formatted.result[0].newText, /^instance RenameContext < LabelContext \{/);
    assert.equal(formatted.result[0].range.start.line, 0);
    assert.equal(
      formatted.result[0].range.end.line,
      RENAME_LML.split("\n").length - 1,
    );

    const lines = RENAME_LML.split(/\r?\n/);
    const position = { line: 1, character: lines[1].indexOf("RenameContext") + 2 };

    const references = await server.request("textDocument/references", {
      textDocument: { uri: renameDocUri },
      position,
      context: { includeDeclaration: true },
    });
    assert.equal(references.result.length, 3);
    for (const reference of references.result) {
      assert.equal(reference.uri, renameDocUri);
      assert.equal(
        lines[reference.range.start.line].slice(
          reference.range.start.character,
          reference.range.end.character,
        ),
        "RenameContext",
      );
    }
    const withoutDeclaration = await server.request("textDocument/references", {
      textDocument: { uri: renameDocUri },
      position,
      context: { includeDeclaration: false },
    });
    assert.equal(withoutDeclaration.result.length, 2);

    const rename = await server.request("textDocument/rename", {
      textDocument: { uri: renameDocUri },
      position,
      newName: "RenamedContext",
    });
    assert.equal(rename.result.changes[renameDocUri].length, 3);
    for (const edit of rename.result.changes[renameDocUri]) {
      assert.equal(edit.newText, "RenamedContext");
    }
    const refused = await server.request("textDocument/rename", {
      textDocument: { uri: renameDocUri },
      position,
      newName: "not an identifier",
    });
    assert.equal(refused.result, null);

    // Unknown requests answer a JSON-RPC MethodNotFound error.
    const unknown = await server.request("textDocument/unknownMethod", {});
    assert.equal(unknown.error?.code, -32601);

    await server.shutdown();
    assert.equal((await server.exit()).code, 0);
    assert.equal(server.junk(), "");
  } finally {
    server.close();
  }
});

test("the lsp module exposes the server factory and the core functions", async () => {
  const sent: LspOutgoingMessage[] = [];
  const server = createLspServer({
    loadLml: (source) => loadLml(source),
    loadLmlWithBase: (source, basePath) => loadLmlWithBase(source, basePath),
    send: (message) => sent.push(message),
  });
  const capabilities = server.initialize().capabilities;
  assert.equal(capabilities.textDocumentSync, 2);
  assert.equal(capabilities.documentFormattingProvider, true);

  // The module's loadProfileText resolves an import against the given directory.
  const modulesDir = path.join(ROOT, "vectors", "profiles", "modules");
  const childText = fs.readFileSync(path.join(modulesDir, "child.lml"), "utf-8");
  const loaded = await loadProfileText(childText, modulesDir);
  assert.equal(loaded.error, null);
  assert.equal(loaded.profile?.instances.ClauseLabelTemplate.properties.pattern, "§%n");
  const withoutBase = await loadProfileText(childText);
  assert.ok(withoutBase.error);

  const isoText = fs.readFileSync(ISO_PROFILE, "utf-8");
  await server.didOpen({
    textDocument: { uri: "file:///iso.lml", version: 1, text: isoText },
  });
  const published = sent.find(
    (message): message is Extract<LspOutgoingMessage, { method: string }> =>
      "method" in message && message.method === "textDocument/publishDiagnostics",
  );
  assert.ok(published, "the server published diagnostics");
  assert.deepEqual((published.params as { diagnostics: unknown[] }).diagnostics, []);

  const tokens = semanticTokens(isoText);
  assert.ok(tokens.length > 0);
  const headers = instanceHeaders(isoText);
  assert.ok(headers.some((header) => header.name === "ClauseContext"));
  assert.equal(headers[0].name, "ISOIECLabelStyle");
  assert.equal(headers[0].type, "LabelStyle");
  assert.equal(headers[0].override, false);

  // The module also carries the stdio transport for embedders.
  const lspModule = await import("../src/lsp.js");
  assert.equal(typeof lspModule.serveLspStdio, "function");
  assert.equal(typeof lspModule.createLspServer, "function");
  assert.equal(typeof lspModule.loadProfileText, "function");
  assert.equal(typeof lspModule.diagnostics, "function");
  assert.equal(typeof lspModule.completions, "function");
  assert.equal(typeof lspModule.hover, "function");
  assert.equal(typeof lspModule.symbols, "function");
  assert.equal(typeof lspModule.definition, "function");
  assert.equal(typeof lspModule.codeActions, "function");
  assert.equal(typeof lspModule.format, "function");
  assert.equal(typeof lspModule.references, "function");
  assert.equal(typeof lspModule.rename, "function");
  assert.equal(typeof lspModule.importPaths, "function");
  assert.equal(lspModule.SEMANTIC_TOKEN_LEGEND.tokenModifiers[0], "declaration");
  assert.ok(lspModule.INSTANCE_TYPES.includes("Labeller"));
});
