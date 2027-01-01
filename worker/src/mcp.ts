/**
 * The hosted MCP endpoint (kaleidl/kaleidl-ts#154, kaleidl/kaleidl-ts#161,
 * kaleidl/kaleidl-ts#162): `POST /mcp` speaks the Model Context
 * Protocol's Streamable HTTP transport over the same twelve-tool
 * registry, resource catalogue (including the MCP App view) and prompt
 * library as the stdio server
 * (`src/mcp-tools.ts`, `kaleidl mcp`, kaleidl/kaleidl-ts#170).
 *
 * The endpoint is **dual-era**: it serves both the modern, stateless
 * `2026-07-28` revision and the legacy initialize-based Streamable HTTP
 * revisions.
 *
 * Modern (`2026-07-28`): the request's protocol version, capabilities and
 * client identity travel in each request's `params._meta`
 * (`io.modelcontextprotocol/protocolVersion`, `clientCapabilities`,
 * `clientInfo`) and are mirrored into the `MCP-Protocol-Version`,
 * `Mcp-Method` and `Mcp-Name` headers, which are validated against the
 * body:
 *
 * - Missing or mismatched `MCP-Protocol-Version`, `Mcp-Method` or
 *   `Mcp-Name` headers answer HTTP `400` with a JSON-RPC
 *   `HeaderMismatch` error (`-32020`). `Mcp-Name` mirrors `params.name`
 *   (or `params.uri` for `resources/read`) and is Base64-decoded from
 *   the `=?base64?…?=` sentinel before comparing.
 * - A protocol version the server does not implement answers HTTP `400`
 *   with `UnsupportedProtocolVersion` (`-32022`, `data.supported`); a
 *   request missing a required `_meta` field answers `400` with invalid
 *   params (`-32602`).
 * - An unimplemented method (including the legacy `initialize`) answers
 *   HTTP `404` with `-32601`.
 * - Results carry `resultType: "complete"` and
 *   `_meta["io.modelcontextprotocol/serverInfo"]`; `server/discover`,
 *   `tools/list`, `resources/list`, `resources/templates/list`,
 *   `resources/read` and `prompts/list` add the caching hints `ttlMs`
 *   and `cacheScope`. A `tools/call` success carries the tool payload
 *   both in the text content item and as `structuredContent` (matching
 *   the tool's `outputSchema`); the static catalogues and the bundled
 *   MCP App view (`ui://kaleidl/label-manifest.html`, served as
 *   `text/html;profile=mcp-app` with a default-deny `_meta.ui` CSP) are
 *   served as resources and three worked prompts are served through
 *   `prompts/get`.
 *   `completion/complete` serves prefix-filtered suggestions for the
 *   resource templates' `{id}` variables and the `choose-profile`
 *   prompt's `use_case` argument (no caching hints — the spec does not
 *   mark completion results cacheable); it requires no `Mcp-Name`
 *   header.
 * - An unknown resource (including an unknown profile id), an unknown
 *   prompt, an unknown completion reference or argument and a missing or
 *   unknown prompt argument answer `400` with JSON-RPC `-32602`.
 * - `Mcp-Session-Id` and `Last-Event-ID` are ignored; no session is
 *   minted and no SSE stream is opened; `GET`/`DELETE` stay `405`.
 *
 * Legacy (`2025-11-25`, `2025-06-18`, `2025-03-26`): the initialize
 * handshake, result shapes and status mapping are unchanged. Every
 * JSON-RPC request or notification is its own `POST`; a request is
 * answered with `Content-Type: application/json`, a notification
 * (`notifications/initialized`, anything without an `id`) is `202
 * Accepted` with no body. `MCP-Protocol-Version` is validated when
 * present (`2025-03-26` assumed when absent); an unsupported value
 * answers `400` in the worker error envelope. Parse errors (`-32700`)
 * and invalid requests (`-32600`) answer HTTP `400`; method-not-found
 * (`-32601`), invalid params (`-32602`) and internal errors (`-32603`)
 * are `200` JSON-RPC error responses.
 *
 * The endpoint is public, stateless and credential-free, so there is no
 * ambient authority for a DNS-rebinding attack to borrow: every `Origin`
 * is accepted (the same wildcard CORS as the REST routes) and `Accept`
 * is not enforced (responses are always `application/json`, which is one
 * of the two media types Streamable HTTP clients list).
 *
 * Tool execution reuses the worker runtime: the LML loader runs the wasm
 * core's `compile_profile` and hydration (`WorkerRuntime#profile`), the
 * shared handlers label through the pure engine.
 */
import {
  HEADER_MISMATCH,
  INVALID_PARAMS,
  INVALID_REQUEST,
  META_PROTOCOL_VERSION,
  METHOD_NOT_FOUND,
  MISSING_REQUIRED_CLIENT_CAPABILITY,
  MODERN_PROTOCOL_VERSIONS,
  PARSE_ERROR,
  UNSUPPORTED_PROTOCOL_VERSION,
  handleMessage,
  hasModernMetadata,
  jsonRpcErrorResponse,
  supportedProtocolVersions,
  type JsonRpcResponse,
  type McpServerOptions,
} from "../../src/mcp-tools.js";
import { HttpError, messageOf } from "./errors.js";
import { CORS_HEADERS, isPlainObject, jsonResponse, readBody } from "./http.js";
import type { WorkerRuntime } from "./runtime.js";

/** The legacy, initialize-based MCP protocol revisions the hosted
 * endpoint negotiates over Streamable HTTP, newest first. */
export const MCP_HTTP_PROTOCOL_VERSIONS: readonly string[] = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
];

/** The modern, per-request-`_meta` protocol revisions the hosted endpoint
 * speaks over Streamable HTTP, newest first. */
export const MCP_HTTP_MODERN_PROTOCOL_VERSIONS: readonly string[] = [
  ...MODERN_PROTOCOL_VERSIONS,
];

/** Every protocol revision the hosted endpoint supports: modern first,
 * then legacy — the `supportedVersions` list of `server/discover` and the
 * `data.supported` list of `UnsupportedProtocolVersionError`. */
export const MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] =
  supportedProtocolVersions({
    protocolVersions: MCP_HTTP_PROTOCOL_VERSIONS,
    modernProtocolVersions: MCP_HTTP_MODERN_PROTOCOL_VERSIONS,
  });

/** The first modern (per-request `_meta`) protocol revision: date-form
 * revisions at or after it are modern, whether or not this server speaks
 * them. */
export const MCP_MODERN_EPOCH = "2026-07-28";

/** The legacy revision `initialize` answers when the client asks for one
 * the endpoint does not negotiate (the latest legacy one it supports). */
export const MCP_HTTP_DEFAULT_PROTOCOL_VERSION = "2025-11-25";

/** The legacy revision assumed, for header validation only, when a legacy
 * request omits `MCP-Protocol-Version` — the Streamable HTTP spec's
 * compatibility default for clients older than `2025-06-18`. */
export const MCP_HTTP_ASSUMED_PROTOCOL_VERSION = "2025-03-26";

export interface McpEndpointOptions {
  /** The package version reported as `serverInfo.version`. */
  version: string;
  /** The worker runtime, initialized on first use. */
  runtime: () => Promise<WorkerRuntime> | WorkerRuntime;
}

/** The shared MCP server options over the worker runtime. */
export function mcpServerOptions(options: McpEndpointOptions): McpServerOptions {
  return {
    version: options.version,
    loadLml: async (source) => (await options.runtime()).profile({ profile: source }),
    protocolVersions: MCP_HTTP_PROTOCOL_VERSIONS,
    modernProtocolVersions: MCP_HTTP_MODERN_PROTOCOL_VERSIONS,
    defaultProtocolVersion: MCP_HTTP_DEFAULT_PROTOCOL_VERSION,
    capabilities: {
      tools: { listChanged: false },
      resources: { listChanged: false },
      prompts: { listChanged: false },
      completions: {},
    },
  };
}

const PROTOCOL_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;

/** True for a date-form protocol revision string (`YYYY-MM-DD`). */
export function isProtocolVersionString(value: string): boolean {
  return PROTOCOL_VERSION_RE.test(value);
}

/** True for a date-form protocol revision at or after `2026-07-28` — the
 * modern (per-request `_meta`) era, whether or not the server speaks it. */
export function isModernProtocolVersion(value: string): boolean {
  return isProtocolVersionString(value) && value >= MCP_MODERN_EPOCH;
}

/** Decodes an `Mcp-Name` header value (MCP 2026-07-28 value encoding): a
 * plain value is returned as-is; the `=?base64?…?=` sentinel form is
 * Base64-decoded as UTF-8. Returns null for a malformed sentinel value. */
export function decodeMcpHeaderValue(raw: string): string | null {
  if (!raw.startsWith("=?base64?")) return raw;
  const match = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(raw);
  if (match === null) return null;
  try {
    const binary = atob(match[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

type HeaderClass = "absent" | "legacy" | "modern" | "invalid";

function classifyProtocolVersionHeader(header: string | null): HeaderClass {
  if (header === null) return "absent";
  if (MCP_HTTP_PROTOCOL_VERSIONS.includes(header)) return "legacy";
  if (isModernProtocolVersion(header)) return "modern";
  return "invalid";
}

/** True when the parsed body carries modern per-request `_meta` (any
 * reserved `io.modelcontextprotocol/*` key under `params._meta`). */
function messageHasModernMeta(message: unknown): boolean {
  if (!isPlainObject(message)) return false;
  const params = message.params;
  return isPlainObject(params) && hasModernMetadata(params._meta);
}

function rpcIdOf(message: unknown): string | number | null {
  if (!isPlainObject(message)) return null;
  const id = message.id;
  if (typeof id === "string" || typeof id === "number" || id === null) return id;
  return null;
}

/** The body value an `Mcp-Name` header mirrors, for the methods whose
 * requests require one: `params.name` for `tools/call` and `prompts/get`,
 * `params.uri` for `resources/read`. Undefined for other methods, or when
 * the body does not carry a string source value (invalid params). */
function mcpNameSource(method: string, params: unknown): string | undefined {
  if (method !== "tools/call" && method !== "resources/read" && method !== "prompts/get") {
    return undefined;
  }
  if (!isPlainObject(params)) return undefined;
  const source = method === "resources/read" ? params.uri : params.name;
  return typeof source === "string" ? source : undefined;
}

/** A JSON-RPC response as HTTP for the legacy revisions: a parse error or
 * invalid request is a `400`, every other JSON-RPC response (including
 * method-not-found and invalid-params errors) is a `200`. */
function legacyRpcResponse(response: JsonRpcResponse): Response {
  const status =
    response.error !== undefined &&
    (response.error.code === PARSE_ERROR || response.error.code === INVALID_REQUEST)
      ? 400
      : 200;
  return jsonResponse(response, status);
}

/** A JSON-RPC response as HTTP for the 2026-07-28 revisions: an unknown
 * method is `404`; `-32020`..`-32022`, invalid params, invalid request and
 * parse errors are `400`; results and other errors are `200`. */
function modernRpcResponse(response: JsonRpcResponse): Response {
  if (response.error === undefined) return jsonResponse(response, 200);
  const code = response.error.code;
  let status = 200;
  if (code === METHOD_NOT_FOUND) {
    status = 404;
  } else if (
    code === HEADER_MISMATCH ||
    code === MISSING_REQUIRED_CLIENT_CAPABILITY ||
    code === UNSUPPORTED_PROTOCOL_VERSION ||
    code === INVALID_PARAMS ||
    code === INVALID_REQUEST ||
    code === PARSE_ERROR
  ) {
    status = 400;
  }
  return jsonResponse(response, status);
}

function modernError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): Response {
  return modernRpcResponse(jsonRpcErrorResponse(id, code, message, data));
}

function acceptedNotification(): Response {
  return new Response(null, { status: 202, headers: CORS_HEADERS });
}

function modernResponseOrAccepted(response: JsonRpcResponse | null): Response {
  if (response === null) return acceptedNotification();
  return modernRpcResponse(response);
}

/** Handles one `POST /mcp`: a single JSON-RPC 2.0 message over Streamable
 * HTTP, in whichever protocol era the request speaks. Returns the
 * JSON-RPC response, or `202 Accepted` with no body for a notification. */
export async function handleMcpPost(
  request: Request,
  options: McpEndpointOptions,
): Promise<Response> {
  const header = request.headers.get("mcp-protocol-version");
  const headerClass = classifyProtocolVersionHeader(header);
  const text = await readBody(request);
  let message: unknown;
  let parseError: unknown;
  let parseFailed = false;
  try {
    message = JSON.parse(text);
  } catch (error) {
    parseFailed = true;
    parseError = error;
  }
  const bodyModern = !parseFailed && messageHasModernMeta(message);
  // A header value that is neither a legacy revision nor a modern date is
  // rejected in the legacy envelope — unless the body carries modern
  // per-request metadata, in which case the modern path validates it.
  if (headerClass === "invalid" && !bodyModern) {
    throw new HttpError(
      400,
      "KALEIDL_INVALID_REQUEST",
      `unsupported MCP-Protocol-Version ${JSON.stringify(header)}; supported: ` +
        MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS.join(", "),
    );
  }
  if (parseFailed) {
    return legacyRpcResponse(
      jsonRpcErrorResponse(null, PARSE_ERROR, `Parse error: ${messageOf(parseError)}`),
    );
  }
  // Modern era: the MCP-Protocol-Version header names a modern revision,
  // or the body carries modern per-request _meta. Everything else keeps
  // the legacy initialize-based semantics (the header, when present, is a
  // legacy revision; absent, the request is assumed 2025-03-26).
  const modern = headerClass === "modern" || bodyModern;
  if (!modern) {
    const response = await handleMessage(message, mcpServerOptions(options));
    if (response === null) return acceptedNotification();
    return legacyRpcResponse(response);
  }
  return handleModernPost(request, message, header, options);
}

/** Validates the 2026-07-28 Streamable HTTP headers and per-request
 * `_meta` of one modern POST and serves it through the shared handler. */
async function handleModernPost(
  request: Request,
  message: unknown,
  header: string | null,
  options: McpEndpointOptions,
): Promise<Response> {
  const id = rpcIdOf(message);
  // This revision defines no client-to-server notifications over
  // Streamable HTTP, and header requirements for notification POSTs are
  // not defined: accept a message without an `id` with 202 and no body.
  if (isPlainObject(message) && !Object.prototype.hasOwnProperty.call(message, "id")) {
    return acceptedNotification();
  }
  // MCP-Protocol-Version: required on every modern POST, and must name a
  // modern revision this server implements.
  if (header === null) {
    return modernError(
      id,
      HEADER_MISMATCH,
      "Header mismatch: missing required MCP-Protocol-Version header",
    );
  }
  if (!MCP_HTTP_MODERN_PROTOCOL_VERSIONS.includes(header)) {
    if (isProtocolVersionString(header)) {
      return modernError(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
        supported: MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS,
        requested: header,
      });
    }
    return modernError(
      id,
      HEADER_MISMATCH,
      `Header mismatch: MCP-Protocol-Version header value ${JSON.stringify(header)} is not a valid protocol version`,
    );
  }
  // Envelope-level malformations (a non-object body, a missing method)
  // are left to the shared handler, which answers -32600; header
  // validation needs a body method to compare against.
  if (!isPlainObject(message) || typeof message.method !== "string") {
    return modernResponseOrAccepted(
      await handleMessage(message, mcpServerOptions(options), { modern: true }),
    );
  }
  const method = message.method;
  // Mcp-Method: required on every request and must match the body method.
  const mcpMethod = request.headers.get("mcp-method");
  if (mcpMethod === null) {
    return modernError(
      id,
      HEADER_MISMATCH,
      "Header mismatch: missing required Mcp-Method header",
    );
  }
  if (mcpMethod !== method) {
    return modernError(
      id,
      HEADER_MISMATCH,
      `Header mismatch: Mcp-Method header value ${JSON.stringify(mcpMethod)} does not match body value ${JSON.stringify(method)}`,
    );
  }
  // Mcp-Name: required for tools/call, resources/read and prompts/get;
  // decoded from the Base64 sentinel form before comparing to the body.
  const nameSource = mcpNameSource(method, message.params);
  if (nameSource !== undefined) {
    const mcpName = request.headers.get("mcp-name");
    if (mcpName === null) {
      return modernError(
        id,
        HEADER_MISMATCH,
        "Header mismatch: missing required Mcp-Name header",
      );
    }
    const decoded = decodeMcpHeaderValue(mcpName);
    if (decoded === null || decoded !== nameSource) {
      return modernError(
        id,
        HEADER_MISMATCH,
        `Header mismatch: Mcp-Name header value ${JSON.stringify(mcpName)} does not match body value ${JSON.stringify(nameSource)}`,
      );
    }
  }
  // The body's _meta protocolVersion must match the MCP-Protocol-Version
  // header. (A missing or non-string per-request protocolVersion is left
  // to the shared handler's required-_meta check: -32602.)
  if (
    isPlainObject(message.params) &&
    isPlainObject(message.params._meta)
  ) {
    const bodyVersion = message.params._meta[META_PROTOCOL_VERSION];
    if (typeof bodyVersion === "string" && bodyVersion !== header) {
      return modernError(
        id,
        HEADER_MISMATCH,
        `Header mismatch: MCP-Protocol-Version header value ${JSON.stringify(header)} does not match body value ${JSON.stringify(bodyVersion)}`,
      );
    }
  }
  // Shared 2026-era handling: required _meta fields (-32602), dispatch
  // (unknown methods -32601 -> HTTP 404), resultType/_meta/caching shape.
  return modernResponseOrAccepted(
    await handleMessage(message, mcpServerOptions(options), { modern: true }),
  );
}
