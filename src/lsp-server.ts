/**
 * The LML language server (kaleidl/kaleidl-ts#124): the Language Server
 * Protocol layer over the pure core in `lsp-core.ts` — document store
 * (incremental and full sync), request/notification handlers, diagnostics
 * publishing, semantic-token delta encoding — plus a stdio JSON-RPC
 * transport (`Content-Length` framing) for `kaleidl lsp [--stdio]`.
 *
 * The session is transport-agnostic: `LspServer` exposes one method per
 * LSP request/notification and sends outgoing notifications through the
 * injected `send`. `createLspServer` builds one for embedders; the VS Code
 * extension wires it to `vscode-languageserver`'s connection, while
 * `serveLspStdio` drives it over `Content-Length`-framed stdin/stdout
 * (the CLI's `lsp` subcommand). No third-party protocol library is needed
 * by the packaged CLI.
 */
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Profile } from "./index.js";
import {
  SEMANTIC_TOKEN_LEGEND,
  codeActions as coreCodeActions,
  completions as coreCompletions,
  definition as coreDefinition,
  diagnostics as coreDiagnostics,
  format as coreFormat,
  hover as coreHover,
  loadProfileTextWith,
  references as coreReferences,
  rename as coreRename,
  semanticTokens as coreSemanticTokens,
  symbols as coreSymbols,
  type CompletionItem,
  type LoadedProfile,
  type LspDiagnostic,
  type LspLoaders,
  type Position,
  type Range,
  type TextEdit,
} from "./lsp-core.js";

/* ------------------------------------------------------------------ *
 * LSP protocol shapes (the subset the server speaks)                   *
 * ------------------------------------------------------------------ */

/** The LSP `DiagnosticSeverity` values. */
export const DiagnosticSeverity = {
  Error: 1,
  Warning: 2,
  Information: 3,
  Hint: 4,
} as const;

/** The LSP `TextDocumentSyncKind` values. */
export const TextDocumentSyncKind = {
  None: 0,
  Full: 1,
  Incremental: 2,
} as const;

/** The LSP `MarkupKind` values. */
export const MarkupKind = {
  PlainText: "plaintext",
  Markdown: "markdown",
} as const;

/** The JSON-RPC error codes the server emits. */
export const LspErrorCode = {
  MethodNotFound: -32601,
  InternalError: -32603,
} as const;

/** An incoming JSON-RPC message (request, notification or response). */
export interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
}

/** An outgoing JSON-RPC message: a notification, a result or an error. */
export type LspOutgoingMessage =
  | { jsonrpc: "2.0"; method: string; params: unknown }
  | { jsonrpc: "2.0"; id: number | string | null; result: unknown }
  | { jsonrpc: "2.0"; id: number | string | null; error: { code: number; message: string } };

/** A diagnostic as it travels on the wire (LSP `Diagnostic`). */
export interface DiagnosticMessage {
  range: Range;
  severity: number;
  source: string;
  message: string;
  code?: string;
}

/** A document symbol (LSP `DocumentSymbol`). */
export interface LspDocumentSymbol {
  name: string;
  detail: string;
  kind: number;
  range: Range;
  selectionRange: Range;
}

/** A location (LSP `Location`). */
export interface LspLocation {
  uri: string;
  range: Range;
}

/** A workspace edit (LSP `WorkspaceEdit`). */
export interface LspWorkspaceEdit {
  changes: Record<string, TextEdit[]>;
}

/** A quick-fix code action (LSP `CodeAction`). */
export interface LspCodeAction {
  title: string;
  kind: string;
  diagnostics: DiagnosticMessage[];
  edit: LspWorkspaceEdit;
}

/** A hover (LSP `Hover`). */
export interface LspHover {
  contents: { kind: "markdown"; value: string };
}

/** Semantic tokens (LSP `SemanticTokens`). */
export interface LspSemanticTokens {
  data: number[];
}

/** The initialize result (LSP `InitializeResult`). */
export interface LspInitializeResult {
  capabilities: {
    textDocumentSync: number;
    completionProvider: { triggerCharacters: string[] };
    hoverProvider: boolean;
    documentSymbolProvider: boolean;
    definitionProvider: boolean;
    codeActionProvider: { codeActionKinds: string[] };
    documentFormattingProvider: boolean;
    referencesProvider: boolean;
    renameProvider: boolean;
    semanticTokensProvider: {
      legend: { tokenTypes: string[]; tokenModifiers: string[] };
      full: boolean;
    };
  };
}

export interface TextDocumentIdentifier {
  uri: string;
}

export interface VersionedTextDocumentIdentifier extends TextDocumentIdentifier {
  version: number;
}

export interface DidOpenTextDocumentParams {
  textDocument: VersionedTextDocumentIdentifier & { languageId?: string; text: string };
}

export interface TextDocumentContentChangeEvent {
  range?: Range;
  rangeLength?: number;
  text: string;
}

export interface DidChangeTextDocumentParams {
  textDocument: VersionedTextDocumentIdentifier;
  contentChanges: TextDocumentContentChangeEvent[];
}

export interface DidCloseTextDocumentParams {
  textDocument: TextDocumentIdentifier;
}

export interface TextDocumentPositionParams {
  textDocument: TextDocumentIdentifier;
  position: Position;
}

export interface DocumentSymbolParams {
  textDocument: TextDocumentIdentifier;
}

export interface CodeActionParams {
  textDocument: TextDocumentIdentifier;
  range: Range;
  context?: { diagnostics?: unknown[]; only?: string[]; triggerKind?: number };
}

export interface DocumentFormattingParams {
  textDocument: TextDocumentIdentifier;
  options?: { tabSize: number; insertSpaces: boolean };
}

export interface ReferenceParams extends TextDocumentPositionParams {
  context?: { includeDeclaration?: boolean };
}

export interface RenameParams extends TextDocumentPositionParams {
  newName: string;
}

export interface SemanticTokensParams {
  textDocument: TextDocumentIdentifier;
}

/* ------------------------------------------------------------------ *
 * Semantic-token delta encoding                                        *
 * ------------------------------------------------------------------ */

/** Encodes semantic tokens as the LSP delta-encoded `data` array (the
 * `SemanticTokensBuilder` of the protocol libraries). */
export class SemanticTokensBuilder {
  private entries: {
    line: number;
    character: number;
    length: number;
    tokenType: number;
    tokenModifiers: number;
  }[] = [];

  push(
    line: number,
    character: number,
    length: number,
    tokenType: number,
    tokenModifiers: number,
  ): void {
    if (length <= 0) return;
    this.entries.push({ line, character, length, tokenType, tokenModifiers });
  }

  build(): LspSemanticTokens {
    const sorted = [...this.entries].sort((a, b) => a.line - b.line || a.character - b.character);
    const data: number[] = [];
    let previousLine = 0;
    let previousCharacter = 0;
    for (const token of sorted) {
      const deltaLine = token.line - previousLine;
      const deltaStart = deltaLine === 0 ? token.character - previousCharacter : token.character;
      data.push(deltaLine, deltaStart, token.length, token.tokenType, token.tokenModifiers);
      previousLine = token.line;
      previousCharacter = token.character;
    }
    return { data };
  }
}

/* ------------------------------------------------------------------ *
 * Text helpers                                                         *
 * ------------------------------------------------------------------ */

/** The offset of a 0-based line/character in `text` (UTF-16 code units,
 * the LSP default position encoding). */
function offsetAt(text: string, position: Position): number {
  let line = 0;
  let offset = 0;
  while (line < position.line) {
    const newline = text.indexOf("\n", offset);
    if (newline < 0) return text.length;
    offset = newline + 1;
    line += 1;
  }
  let lineEnd = text.indexOf("\n", offset);
  if (lineEnd < 0) lineEnd = text.length;
  return Math.min(offset + Math.max(0, position.character), lineEnd);
}

/** The 0-based line/character of an offset in `text`. */
function positionAt(text: string, offset: number): Position {
  const limit = Math.max(0, Math.min(offset, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < limit; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lineStart = i + 1;
    }
  }
  return { line, character: limit - lineStart };
}

/** Applies one LSP content change to the document text: a range edit
 * splices the replacement in; a change without a range replaces the whole
 * text. */
function applyContentChange(
  text: string,
  change: TextDocumentContentChangeEvent,
): string {
  if (!change.range) return change.text;
  const start = offsetAt(text, change.range.start);
  const end = offsetAt(text, change.range.end);
  return text.slice(0, start) + change.text + text.slice(end);
}

/** The LSP range of a 0-based line/character/length item. */
export function rangeOf(item: { line: number; character: number; length: number }): Range {
  return {
    start: { line: item.line, character: item.character },
    end: { line: item.line, character: item.character + item.length },
  };
}

/** The LSP diagnostic for a core diagnostic (source `kaleidl`). */
export function toLspDiagnostic(diagnostic: LspDiagnostic): DiagnosticMessage {
  const lsp: DiagnosticMessage = {
    range: rangeOf(diagnostic),
    severity:
      diagnostic.severity === "warning" ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error,
    source: "kaleidl",
    message: diagnostic.message,
  };
  if (diagnostic.code !== undefined) lsp.code = diagnostic.code;
  return lsp;
}

/** The directory of a `file:` document URI — the base its LML module
 * `import` paths resolve from — or undefined for other schemes. */
function directoryOfUri(uri: string): string | undefined {
  if (typeof uri !== "string" || !uri.startsWith("file:")) return undefined;
  try {
    return path.dirname(fileURLToPath(uri));
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ *
 * The session                                                          *
 * ------------------------------------------------------------------ */

/** The options of an `LspServer`: the profile loaders, the outgoing
 * message sink, and optional document-directory / exit / log hooks. */
export interface LspServerOptions {
  /** The text-level LML loader (no base directory). */
  loadLml(source: string): Promise<Profile>;
  /** The LML loader whose `import "path"` directives resolve from a base
   * directory (the open document's directory). */
  loadLmlWithBase(source: string, basePath: string): Promise<Profile>;
  /** Receives every outgoing JSON-RPC message: notifications
   * (`publishDiagnostics`) and, for transports driving `handleMessage`,
   * responses. */
  send(message: LspOutgoingMessage): void;
  /** The directory a document URI's imports resolve from; defaults to the
   * directory of a `file:` URI. */
  documentDirectory?(uri: string): string | undefined;
  /** Called on the `exit` notification with the LSP exit status: 0 when
   * `shutdown` was received first, 1 otherwise. */
  onExit?(status: number): void;
  /** Receives diagnostic log lines (never written to the protocol's
   * stdout by the server itself). */
  log?(line: string): void;
}

/**
 * The LML language server session. One method per LSP request or
 * notification (the ones the server advertises); `handleMessage` is the
 * raw JSON-RPC dispatcher a framing transport (or an embedder) calls.
 */
export class LspServer {
  private readonly options: LspServerOptions;
  private readonly loaders: LspLoaders;
  /** uri -> the document text and version of the last sync. */
  private readonly documents = new Map<string, { text: string; version: number | null }>();
  /** uri -> { profile, error } of the last parse. */
  private readonly loaded = new Map<string, LoadedProfile>();
  /** uri -> the in-flight refresh promise. */
  private readonly refreshing = new Map<string, Promise<void>>();
  /** uri -> the sequence number of the latest refresh (stale ones are
   * dropped, so rapid edits never publish an older parse). */
  private readonly refreshSequence = new Map<string, number>();
  private shutdownReceivedFlag = false;

  constructor(options: LspServerOptions) {
    this.options = options;
    this.loaders = { loadLml: options.loadLml, loadLmlWithBase: options.loadLmlWithBase };
  }

  /** Whether the client sent `shutdown` (the `exit` status is 0 only
   * after it). */
  get shutdownReceived(): boolean {
    return this.shutdownReceivedFlag;
  }

  /** The server capabilities, per the LSP `initialize` request. */
  initialize(): LspInitializeResult {
    return {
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
        semanticTokensProvider: { legend: SEMANTIC_TOKEN_LEGEND, full: true },
      },
    };
  }

  /** The `initialized` notification: nothing to do. */
  initialized(): void {
    // The server advertises no dynamic registrations.
  }

  /** The `shutdown` request: remembers the shutdown and answers null. */
  shutdown(): null {
    this.shutdownReceivedFlag = true;
    return null;
  }

  /** The `exit` notification: notifies the transport with the LSP status
   * (0 after `shutdown`, 1 otherwise). */
  exit(): void {
    this.options.onExit?.(this.shutdownReceivedFlag ? 0 : 1);
  }

  /** `textDocument/didOpen`: stores the text and publishes its
   * diagnostics. */
  async didOpen(params: DidOpenTextDocumentParams): Promise<void> {
    const textDocument = params.textDocument;
    this.documents.set(textDocument.uri, {
      text: textDocument.text,
      version: textDocument.version ?? null,
    });
    await this.startRefresh(textDocument.uri);
  }

  /** `textDocument/didChange`: applies the content changes (incremental
   * range edits or whole-text replacements) and publishes diagnostics. */
  async didChange(params: DidChangeTextDocumentParams): Promise<void> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return;
    let text = document.text;
    for (const change of params.contentChanges ?? []) text = applyContentChange(text, change);
    this.documents.set(uri, { text, version: params.textDocument.version ?? document.version });
    await this.startRefresh(uri);
  }

  /** `textDocument/didClose`: forgets the document and clears its
   * diagnostics. */
  didClose(params: DidCloseTextDocumentParams): void {
    const uri = params.textDocument.uri;
    this.documents.delete(uri);
    this.loaded.delete(uri);
    this.refreshSequence.delete(uri);
    this.refreshing.delete(uri);
    this.sendNotification("textDocument/publishDiagnostics", { uri, diagnostics: [] });
  }

  /** `textDocument/completion`. */
  async completion(params: TextDocumentPositionParams): Promise<CompletionItem[]> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return [];
    const state = await this.loadedState(uri);
    return coreCompletions(
      document.text,
      params.position.line,
      params.position.character,
      state?.profile ?? null,
    );
  }

  /** `textDocument/hover`. */
  async hover(params: TextDocumentPositionParams): Promise<LspHover | null> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return null;
    const state = await this.loadedState(uri);
    const value = coreHover(
      document.text,
      params.position.line,
      params.position.character,
      state?.profile ?? null,
    );
    return value === null ? null : { contents: { kind: MarkupKind.Markdown, value } };
  }

  /** `textDocument/documentSymbol`. */
  documentSymbol(params: DocumentSymbolParams): LspDocumentSymbol[] {
    const document = this.documents.get(params.textDocument.uri);
    if (!document) return [];
    const text = document.text;
    const lineCount = text.split(/\r?\n/).length;
    return coreSymbols(text)
      .map((symbol) => ({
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
      }))
      .filter((symbol) => symbol.range.start.line < lineCount);
  }

  /** `textDocument/definition`. */
  definition(params: TextDocumentPositionParams): LspLocation | null {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return null;
    const line = coreDefinition(document.text, params.position.line, params.position.character);
    if (line === null) return null;
    return { uri, range: { start: { line, character: 0 }, end: { line, character: 0 } } };
  }

  /** `textDocument/codeAction`: the quick fixes for the lint diagnostics
   * overlapping the range. */
  async codeAction(params: CodeActionParams): Promise<LspCodeAction[]> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    const state = await this.loadedState(uri);
    if (!document || !state) return [];
    return coreCodeActions(document.text, state, params.range).map((action) => ({
      title: action.title,
      kind: action.kind,
      diagnostics: [toLspDiagnostic(action.diagnostic)],
      edit: { changes: { [uri]: action.edits } },
    }));
  }

  /** `textDocument/formatting`: the canonical LML of the document as one
   * whole-text edit, or no edits when the document does not parse or is an
   * LML module. */
  async formatting(params: DocumentFormattingParams): Promise<TextEdit[]> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    const state = await this.loadedState(uri);
    if (!document || !state) return [];
    const text = document.text;
    const formatted = coreFormat(text, state);
    if (formatted === null) return [];
    return [
      {
        range: {
          start: { line: 0, character: 0 },
          end: positionAt(text, text.length),
        },
        newText: formatted,
      },
    ];
  }

  /** `textDocument/references`. */
  async references(params: ReferenceParams): Promise<LspLocation[] | null> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return null;
    const includeDeclaration = params.context?.includeDeclaration !== false;
    const occurrences = coreReferences(
      document.text,
      params.position.line,
      params.position.character,
      includeDeclaration,
    );
    if (occurrences === null) return null;
    return occurrences.map((occurrence) => ({ uri, range: rangeOf(occurrence) }));
  }

  /** `textDocument/rename`. */
  async rename(params: RenameParams): Promise<LspWorkspaceEdit | null> {
    const uri = params.textDocument.uri;
    const document = this.documents.get(uri);
    if (!document) return null;
    const edits = coreRename(
      document.text,
      params.position.line,
      params.position.character,
      params.newName,
    );
    if (edits === null) return null;
    return {
      changes: {
        [uri]: edits.map((edit) => ({ range: rangeOf(edit), newText: edit.newText })),
      },
    };
  }

  /** `textDocument/semanticTokens/full`: the delta-encoded tokens. */
  semanticTokensFull(params: SemanticTokensParams): LspSemanticTokens {
    const document = this.documents.get(params.textDocument.uri);
    if (!document) return { data: [] };
    const types = SEMANTIC_TOKEN_LEGEND.tokenTypes;
    const modifiers = SEMANTIC_TOKEN_LEGEND.tokenModifiers;
    const builder = new SemanticTokensBuilder();
    for (const token of coreSemanticTokens(document.text)) {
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
  }

  /**
   * Dispatches one JSON-RPC message: a request is answered with a result
   * or an error; a notification is handled without a response. Messages
   * without a `method` (client responses) are ignored.
   */
  async handleMessage(message: JsonRpcMessage): Promise<void> {
    const { id, method, params } = message;
    if (typeof method !== "string") return;
    if (id === undefined) {
      await this.handleNotification(method, params);
      return;
    }
    try {
      const result = await this.handleRequest(method, params);
      this.send({ jsonrpc: "2.0", id, result });
    } catch (error) {
      if (error instanceof UnknownMethodError) {
        this.send({
          jsonrpc: "2.0",
          id,
          error: { code: LspErrorCode.MethodNotFound, message: error.message },
        });
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      this.log(`lsp: ${method} failed: ${detail}`);
      this.send({
        jsonrpc: "2.0",
        id,
        error: { code: LspErrorCode.InternalError, message: detail },
      });
    }
  }

  private async handleNotification(method: string, params: unknown): Promise<void> {
    try {
      switch (method) {
        case "initialized":
          this.initialized();
          return;
        case "exit":
          this.exit();
          return;
        case "textDocument/didOpen":
          await this.didOpen(params as DidOpenTextDocumentParams);
          return;
        case "textDocument/didChange":
          await this.didChange(params as DidChangeTextDocumentParams);
          return;
        case "textDocument/didClose":
          this.didClose(params as DidCloseTextDocumentParams);
          return;
        default:
          // Unknown notifications (workspace/didChangeConfiguration,
          // $/setTrace, …) are ignored, as the protocol requires.
          return;
      }
    } catch (error) {
      this.log(
        `lsp: ${method} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async handleRequest(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize();
      case "shutdown":
        return this.shutdown();
      case "textDocument/completion":
        return this.completion(params as TextDocumentPositionParams);
      case "textDocument/hover":
        return this.hover(params as TextDocumentPositionParams);
      case "textDocument/documentSymbol":
        return this.documentSymbol(params as DocumentSymbolParams);
      case "textDocument/definition":
        return this.definition(params as TextDocumentPositionParams);
      case "textDocument/codeAction":
        return this.codeAction(params as CodeActionParams);
      case "textDocument/formatting":
        return this.formatting(params as DocumentFormattingParams);
      case "textDocument/references":
        return this.references(params as ReferenceParams);
      case "textDocument/rename":
        return this.rename(params as RenameParams);
      case "textDocument/semanticTokens/full":
        return this.semanticTokensFull(params as SemanticTokensParams);
      default:
        throw new UnknownMethodError(method);
    }
  }

  private send(message: LspOutgoingMessage): void {
    try {
      this.options.send(message);
    } catch (error) {
      this.log(`lsp: send failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private sendNotification(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private log(line: string): void {
    this.options.log?.(line);
  }

  private directoryOf(uri: string): string | undefined {
    return this.options.documentDirectory
      ? this.options.documentDirectory(uri)
      : directoryOfUri(uri);
  }

  /** Starts a parse of the document and publishes its diagnostics; a
   * newer refresh for the same document supersedes an older one. */
  private startRefresh(uri: string): Promise<void> {
    const sequence = (this.refreshSequence.get(uri) ?? 0) + 1;
    this.refreshSequence.set(uri, sequence);
    const run = this.refresh(uri, sequence);
    const tracked = run.finally(() => {
      if (this.refreshing.get(uri) === tracked) this.refreshing.delete(uri);
    });
    this.refreshing.set(uri, tracked);
    return tracked;
  }

  private async refresh(uri: string, sequence: number): Promise<void> {
    const document = this.documents.get(uri);
    if (!document) return;
    const text = document.text;
    const state = await loadProfileTextWith(this.loaders, text, this.directoryOf(uri));
    if (this.refreshSequence.get(uri) !== sequence) return;
    this.loaded.set(uri, state);
    this.sendNotification("textDocument/publishDiagnostics", {
      uri,
      diagnostics: coreDiagnostics(text, state).map(toLspDiagnostic),
    });
  }

  /** The last parsed state of the document, waiting for an in-flight
   * refresh so a request right after `didOpen`/`didChange` sees it. */
  private async loadedState(uri: string): Promise<LoadedProfile | undefined> {
    const pending = this.refreshing.get(uri);
    if (pending) await pending;
    return this.loaded.get(uri);
  }
}

class UnknownMethodError extends Error {
  constructor(method: string) {
    super(`method not found: ${method}`);
  }
}

/** Creates an `LspServer` for the given options (the server factory
 * `kaleidl/lsp` exposes to embedders). */
export function createLspServer(options: LspServerOptions): LspServer {
  return new LspServer(options);
}

/* ------------------------------------------------------------------ *
 * Stdio transport: Content-Length framing                              *
 * ------------------------------------------------------------------ */

/** The `Content-Length` header of an LSP frame. */
const CONTENT_LENGTH = /content-length:\s*(\d+)/i;

/** Frames one JSON-RPC message as an LSP `Content-Length` message (the
 * body's byte length, UTF-8). */
export function frameMessage(message: unknown): string {
  const body = JSON.stringify(message);
  return `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`;
}

/** Writes one framed JSON-RPC message to `output`; a closed output is
 * ignored (the client went away). */
export function writeMessage(
  output: { write(chunk: string | Uint8Array): unknown },
  message: unknown,
): void {
  try {
    output.write(frameMessage(message));
  } catch {
    // Nothing left to write to.
  }
}

/** Incremental decoder for `Content-Length`-framed JSON-RPC messages: feed
 * it chunks as they arrive and it yields every complete message. */
export class LspFraming {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly log: (line: string) => void;

  constructor(log: (line: string) => void = () => {}) {
    this.log = log;
  }

  push(chunk: Buffer | Uint8Array | string): JsonRpcMessage[] {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    this.buffer = this.buffer.length === 0 ? bytes : Buffer.concat([this.buffer, bytes]);
    const messages: JsonRpcMessage[] = [];
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) break;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = CONTENT_LENGTH.exec(header);
      if (!match) {
        this.log("lsp: frame without Content-Length header dropped");
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      if (this.buffer.length < headerEnd + 4 + length) break;
      const body = this.buffer
        .subarray(headerEnd + 4, headerEnd + 4 + length)
        .toString("utf8");
      this.buffer = this.buffer.subarray(headerEnd + 4 + length);
      try {
        messages.push(JSON.parse(body) as JsonRpcMessage);
      } catch {
        this.log("lsp: message body is not valid JSON");
      }
    }
    return messages;
  }
}

/** The stdio transport options for `serveLspStdio`. */
export interface LspStdioOptions {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  loadLml(source: string): Promise<Profile>;
  loadLmlWithBase(source: string, basePath: string): Promise<Profile>;
  documentDirectory?(uri: string): string | undefined;
  log?(line: string): void;
}

/**
 * Serves LSP over `Content-Length`-framed stdin/stdout: reads messages
 * from `input`, runs them through an `LspServer` in order, writes every
 * response and notification to `output` (never anything else — logs go to
 * `log`, stderr by default), and resolves with the LSP exit status on the
 * `exit` notification (0 after `shutdown`, 1 otherwise) or on input EOF
 * (0 when `shutdown` was received, 1 otherwise).
 */
export function serveLspStdio(options: LspStdioOptions): Promise<number> {
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  return new Promise<number>((resolve) => {
    let settled = false;
    let onData: (chunk: Buffer | Uint8Array | string) => void = () => {};
    let onEnd: () => void = () => {};
    const finish = (status: number) => {
      if (settled) return;
      settled = true;
      options.input.removeListener("data", onData);
      options.input.removeListener("end", onEnd);
      options.input.removeListener("close", onEnd);
      // Release stdin so the process exits once the CLI resolves.
      const stream = options.input as unknown as { pause?: () => unknown; unref?: () => unknown };
      if (typeof stream.pause === "function") stream.pause();
      if (typeof stream.unref === "function") stream.unref();
      resolve(status);
    };
    const server = createLspServer({
      loadLml: options.loadLml,
      loadLmlWithBase: options.loadLmlWithBase,
      documentDirectory: options.documentDirectory,
      log,
      send: (message) => writeMessage(options.output, message),
      onExit: finish,
    });
    const framing = new LspFraming(log);
    let chain: Promise<void> = Promise.resolve();
    onData = (chunk) => {
      for (const message of framing.push(chunk)) {
        chain = chain
          .then(() => server.handleMessage(message))
          .catch((error: unknown) => {
            log(`lsp: ${error instanceof Error ? error.message : String(error)}`);
          });
      }
    };
    onEnd = () => {
      chain.then(() => finish(server.shutdownReceived ? 0 : 1));
    };
    options.input.on("data", onData);
    options.input.on("end", onEnd);
    options.input.on("close", onEnd);
  });
}
