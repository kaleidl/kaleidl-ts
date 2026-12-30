#!/usr/bin/env node
/**
 * The LML language server (kaleidl/kaleidl-ts#73): diagnostics,
 * completion, hover, document symbols, go-to-definition, code actions,
 * formatting, references, rename and semantic tokens over the Language
 * Server Protocol (stdio). The work is in `lib/lsp-core.js`; this file is
 * the protocol wiring. Run as `kaleidl-lsp` (the package bin) or through
 * the extension's client (`main.js`).
 */
"use strict";

const {
  createConnection,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
  DiagnosticSeverity,
  MarkupKind,
  SemanticTokensBuilder,
} = require("vscode-languageserver/node");
const { TextDocument } = require("vscode-languageserver-textdocument");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const core = require("./lib/lsp-core.js");

// The client (VS Code's LanguageClient) names its transport on the
// command line (--node-ipc, --stdio, …); a server started without one —
// `kaleidl-lsp` from a shell, a pipe — speaks stdio.
const TRANSPORT_FLAG = /(^--stdio$|^--node-ipc$|^--socket=|^--pipe=|^--client=)/;
const connection = TRANSPORT_FLAG.test(process.argv.slice(2).join(" "))
  ? createConnection(ProposedFeatures.all)
  : createConnection(ProposedFeatures.all, process.stdin, process.stdout);

connection.onInitialize(() => ({
  capabilities: {
    textDocumentSync: TextDocumentSyncKind.Incremental,
    completionProvider: { triggerCharacters: ["(", ":", " ", "<", "=", "%"] },
    hoverProvider: true,
    documentSymbolProvider: true,
    definitionProvider: true,
    codeActionProvider: { codeActionKinds: ["quickfix"] },
    documentFormattingProvider: true,
    referencesProvider: true,
    renameProvider: true,
    semanticTokensProvider: { legend: core.SEMANTIC_TOKEN_LEGEND, full: true },
  },
}));
const documents = new TextDocuments(TextDocument);
/** uri -> { profile, error } of the last parse. */
const loaded = new Map();

/** The LSP range of a 0-based line/character/length item. */
function rangeOf(item) {
  return {
    start: { line: item.line, character: item.character },
    end: { line: item.line, character: item.character + item.length },
  };
}

function toDiagnostic(diagnostic) {
  const lsp = {
    range: rangeOf(diagnostic),
    severity: diagnostic.severity === "warning" ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
    source: "kaleidl",
    message: diagnostic.message,
  };
  if (diagnostic.code !== undefined) lsp.code = diagnostic.code;
  return lsp;
}

/** The directory of a `file:` document URI — the base its LML module
 * `import` paths resolve from — or undefined for other schemes. */
function directoryOf(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file:")) return undefined;
  try {
    return path.dirname(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

async function refresh(document) {
  const text = document.getText();
  const state = await core.loadProfileText(text, directoryOf(document.uri));
  loaded.set(document.uri, state);
  connection.sendDiagnostics({
    uri: document.uri,
    diagnostics: core.diagnostics(text, state).map(toDiagnostic),
  });
}

documents.onDidOpen(({ document }) => void refresh(document));
documents.onDidChangeContent(({ document }) => void refresh(document));
documents.onDidClose(({ document }) => {
  loaded.delete(document.uri);
  connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
});

connection.onCompletion(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return [];
  const profile = loaded.get(textDocument.uri)?.profile ?? null;
  return core.completions(document.getText(), position.line, position.character, profile);
});

connection.onHover(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return null;
  const profile = loaded.get(textDocument.uri)?.profile ?? null;
  const text = core.hover(document.getText(), position.line, position.character, profile);
  return text === null ? null : { contents: { kind: MarkupKind.Markdown, value: text } };
});

connection.onDocumentSymbol(({ textDocument }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return [];
  const text = document.getText();
  const lineCount = text.split(/\r?\n/).length;
  return core.symbols(text).map((symbol) => ({
    name: symbol.name,
    detail: symbol.detail,
    kind: symbol.kind,
    range: {
      start: { line: symbol.startLine, character: 0 },
      end: { line: symbol.endLine, character: Number.MAX_SAFE_INTEGER },
    },
    selectionRange: {
      start: { line: symbol.startLine, character: symbol.selectionCharacter },
      end: {
        line: symbol.startLine,
        character: symbol.selectionCharacter + symbol.selectionLength,
      },
    },
  })).filter((symbol) => symbol.range.start.line < lineCount);
});

connection.onDefinition(({ textDocument, position }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return null;
  const line = core.definition(document.getText(), position.line, position.character);
  if (line === null) return null;
  return {
    uri: textDocument.uri,
    range: { start: { line, character: 0 }, end: { line, character: 0 } },
  };
});

connection.onCodeAction(({ textDocument, range }) => {
  const document = documents.get(textDocument.uri);
  const state = loaded.get(textDocument.uri);
  if (!document || !state) return [];
  return core.codeActions(document.getText(), state, range).map((action) => ({
    title: action.title,
    kind: action.kind,
    diagnostics: [toDiagnostic(action.diagnostic)],
    edit: { changes: { [textDocument.uri]: action.edits } },
  }));
});

connection.onDocumentFormatting(({ textDocument }) => {
  const document = documents.get(textDocument.uri);
  const state = loaded.get(textDocument.uri);
  if (!document || !state) return [];
  const text = document.getText();
  const formatted = core.format(text, state);
  if (formatted === null) return [];
  return [
    {
      range: {
        start: { line: 0, character: 0 },
        end: document.positionAt(text.length),
      },
      newText: formatted,
    },
  ];
});

connection.onReferences(({ textDocument, position, context }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return null;
  const includeDeclaration = context?.includeDeclaration !== false;
  const occurrences = core.references(
    document.getText(),
    position.line,
    position.character,
    includeDeclaration,
  );
  if (occurrences === null) return null;
  return occurrences.map((occurrence) => ({
    uri: textDocument.uri,
    range: rangeOf(occurrence),
  }));
});

connection.onRenameRequest(({ textDocument, position, newName }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return null;
  const edits = core.rename(
    document.getText(),
    position.line,
    position.character,
    newName,
  );
  if (edits === null) return null;
  return {
    changes: {
      [textDocument.uri]: edits.map((edit) => ({
        range: rangeOf(edit),
        newText: edit.newText,
      })),
    },
  };
});

connection.onRequest("textDocument/semanticTokens/full", ({ textDocument }) => {
  const document = documents.get(textDocument.uri);
  if (!document) return { data: [] };
  const types = core.SEMANTIC_TOKEN_LEGEND.tokenTypes;
  const modifiers = core.SEMANTIC_TOKEN_LEGEND.tokenModifiers;
  const builder = new SemanticTokensBuilder();
  for (const token of core.semanticTokens(document.getText())) {
    const typeIndex = types.indexOf(token.tokenType);
    if (typeIndex < 0) continue;
    let modifierBits = 0;
    for (const modifier of token.tokenModifiers) {
      const index = modifiers.indexOf(modifier);
      if (index >= 0) modifierBits |= 1 << index;
    }
    builder.push(token.line, token.character, token.length, typeIndex, modifierBits);
  }
  return builder.build();
});

documents.listen(connection);
connection.listen();
