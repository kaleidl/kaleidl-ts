/**
 * The VS Code client of the LML language server (kaleidl/kaleidl-ts#73):
 * starts `server.js` for `.lml` documents. The highlighting comes from the
 * grammar declared in package.json; everything the server does
 * (diagnostics, code actions, formatting, completion, hover, symbols,
 * go-to-definition, references, rename, semantic tokens) from there.
 */
"use strict";

const path = require("node:path");
const { LanguageClient } = require("vscode-languageclient/node");

let client = null;

function activate(context) {
  const serverModule = context.asAbsolutePath(path.join("server.js"));
  const serverOptions = {
    run: { module: serverModule },
    debug: { module: serverModule, options: { execArgv: ["--nolazy"] } },
  };
  const clientOptions = {
    documentSelector: [{ scheme: "file", language: "lml" }],
  };
  client = new LanguageClient("kaleidl-lml", "LML language server", serverOptions, clientOptions);
  context.subscriptions.push(client.start());
}

function deactivate() {
  return client ? client.stop() : undefined;
}

module.exports = { activate, deactivate };
