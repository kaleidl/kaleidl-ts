/**
 * The LML language server's core (kaleidl/kaleidl-ts#73): a thin shim over
 * the packaged `kaleidl/lsp` entry — the TypeScript core and protocol
 * session live in kaleidl/kaleidl-ts `src/lsp-core.ts` / `src/lsp-server.ts`
 * (ported in kaleidl/kaleidl-ts#124), and `kaleidl/lsp` carries them. Kept
 * so the extension's module path (and `test/lsp.test.mjs`) keeps working;
 * new code imports `kaleidl/lsp` directly.
 */
"use strict";

module.exports = require("kaleidl/lsp");
