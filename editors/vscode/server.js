#!/usr/bin/env node
/**
 * The LML language server of the VS Code extension (kaleidl/kaleidl-ts#73):
 * a thin transport adapter. The server itself lives in the package —
 * `kaleidl/lsp`, the TypeScript core and protocol session ported in
 * kaleidl/kaleidl-ts#124 — so this file only connects it to the
 * `vscode-languageserver` connection the extension client speaks to
 * (stdio or node IPC). Run as `kaleidl-lsp` (the package bin) or through
 * the extension's client (`main.js`).
 */
"use strict";

const { createConnection, ProposedFeatures } = require("vscode-languageserver/node");
const { createLspServer, loadLml, loadLmlWithBase } = require("kaleidl/lsp");

// The client (VS Code's LanguageClient) names its transport on the
// command line (--node-ipc, --stdio, …); a server started without one —
// `kaleidl-lsp` from a shell, a pipe — speaks stdio.
const TRANSPORT_FLAG = /(^--stdio$|^--node-ipc$|^--socket=|^--pipe=|^--client=)/;
const connection = TRANSPORT_FLAG.test(process.argv.slice(2).join(" "))
  ? createConnection(ProposedFeatures.all)
  : createConnection(ProposedFeatures.all, process.stdin, process.stdout);

const server = createLspServer({
  loadLml: (source) => loadLml(source),
  loadLmlWithBase: (source, basePath) => loadLmlWithBase(source, basePath),
  // The session sends notifications only (diagnostics); responses are the
  // connection's own.
  send: (message) => {
    if (typeof message.method === "string") {
      void Promise.resolve(connection.sendNotification(message.method, message.params)).catch(
        () => {},
      );
    }
  },
});

connection.onInitialize(() => server.initialize());
connection.onNotification("textDocument/didOpen", (params) => server.didOpen(params));
connection.onNotification("textDocument/didChange", (params) => server.didChange(params));
connection.onNotification("textDocument/didClose", (params) => server.didClose(params));
connection.onCompletion((params) => server.completion(params));
connection.onHover((params) => server.hover(params));
connection.onDocumentSymbol((params) => server.documentSymbol(params));
connection.onDefinition((params) => server.definition(params));
connection.onCodeAction((params) => server.codeAction(params));
connection.onDocumentFormatting((params) => server.formatting(params));
connection.onReferences((params) => server.references(params));
connection.onRenameRequest((params) => server.rename(params));
connection.onRequest("textDocument/semanticTokens/full", (params) =>
  server.semanticTokensFull(params),
);

connection.listen();
