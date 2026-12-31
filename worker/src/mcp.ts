/**
 * The hosted MCP endpoint (kaleidl/kaleidl-ts#154): `POST /mcp` speaks
 * the Model Context Protocol's Streamable HTTP transport, stateless, over
 * the same twelve-tool registry as the stdio server (`src/mcp-tools.ts`,
 * `kaleidl mcp`).
 *
 * Transport (MCP Streamable HTTP, legacy initialize-based revisions):
 *
 * - Every JSON-RPC request or notification is its own `POST`. A request
 *   is answered with `Content-Type: application/json` (no SSE stream);
 *   a notification (`notifications/initialized`, anything without an
 *   `id`) is answered `202 Accepted` with no body.
 * - `GET /mcp` and `DELETE /mcp` are `405` (`Allow: POST`): there is no
 *   server-initiated stream and no protocol-level session (`Mcp-Session-Id`
 *   is neither minted nor required; any client-sent one is ignored).
 * - The endpoint negotiates `2025-11-25`, `2025-06-18` and `2025-03-26`
 *   (the revisions that define Streamable HTTP; `2025-11-25` is the
 *   default when the client asks for an unknown one). `2024-11-05`'s
 *   HTTP+SSE transport is not served, and the `2026-07-28` revision —
 *   which removes the initialize handshake for per-request `_meta`,
 *   `server/discover` and `resultType` — is a different protocol model,
 *   so it is not served either.
 * - `MCP-Protocol-Version` is validated when present: an unsupported
 *   value is a `400` `KALEIDL_INVALID_REQUEST`; absent, the request is
 *   treated as `2025-03-26` (the spec's compatibility default).
 * - The body is a single JSON-RPC 2.0 message capped at `MAX_BODY_BYTES`.
 *   Parse errors (`-32700`) and invalid requests (`-32600`) answer HTTP
 *   `400`; method-not-found (`-32601`), invalid params (`-32602`) and
 *   internal errors (`-32603`) are `200` JSON-RPC error responses, and
 *   tool failures are `isError: true` tool results — the stdio server's
 *   semantics.
 * - The endpoint is public, stateless and credential-free, so there is
 *   no ambient authority for a DNS-rebinding attack to borrow: every
 *   `Origin` is accepted (the same wildcard CORS as the REST routes)
 *   and `Accept` is not enforced (responses are always `application/json`,
 *   which is one of the two media types Streamable HTTP clients list).
 *
 * Tool execution reuses the worker runtime: the LML loader runs the wasm
 * core's `compile_profile` and hydration (`WorkerRuntime#profile`), the
 * shared handlers label through the pure engine.
 */
import {
  INVALID_REQUEST,
  PARSE_ERROR,
  handleMessage,
  jsonRpcErrorResponse,
  type JsonRpcResponse,
  type McpServerOptions,
} from "../../src/mcp-tools.js";
import { HttpError, messageOf } from "./errors.js";
import { CORS_HEADERS, jsonResponse, readBody } from "./http.js";
import type { WorkerRuntime } from "./runtime.js";

/** The MCP protocol revisions the hosted endpoint negotiates over the
 * Streamable HTTP transport, newest first. */
export const MCP_HTTP_PROTOCOL_VERSIONS: readonly string[] = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
];

/** The revision `initialize` answers when the client asks for one the
 * endpoint does not negotiate (the latest it supports). */
export const MCP_HTTP_DEFAULT_PROTOCOL_VERSION = "2025-11-25";

/** The revision assumed, for header validation only, when a request
 * omits `MCP-Protocol-Version` — the Streamable HTTP spec's compatibility
 * default for clients older than `2025-06-18`. */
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
    defaultProtocolVersion: MCP_HTTP_DEFAULT_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
  };
}

/** Validates the `MCP-Protocol-Version` header: an unsupported value is a
 * `400`; an absent header is the spec's `2025-03-26` default. Returns the
 * protocol revision the request is taken to speak. */
export function checkProtocolVersionHeader(request: Request): string {
  const header = request.headers.get("mcp-protocol-version");
  if (header === null) return MCP_HTTP_ASSUMED_PROTOCOL_VERSION;
  if (!MCP_HTTP_PROTOCOL_VERSIONS.includes(header)) {
    throw new HttpError(
      400,
      "KALEIDL_INVALID_REQUEST",
      `unsupported MCP-Protocol-Version ${JSON.stringify(header)}; supported: ` +
        MCP_HTTP_PROTOCOL_VERSIONS.join(", "),
    );
  }
  return header;
}

/** A JSON-RPC response as HTTP: a parse error or invalid request is a
 * `400`, every other JSON-RPC response (including method-not-found and
 * invalid-params errors) is a `200`. */
function rpcResponse(response: JsonRpcResponse): Response {
  const status =
    response.error !== undefined &&
    (response.error.code === PARSE_ERROR || response.error.code === INVALID_REQUEST)
      ? 400
      : 200;
  return jsonResponse(response, status);
}

/** Handles one `POST /mcp`: a single JSON-RPC 2.0 message over Streamable
 * HTTP. Returns the JSON-RPC response, or `202 Accepted` with no body for
 * a notification. */
export async function handleMcpPost(
  request: Request,
  options: McpEndpointOptions,
): Promise<Response> {
  checkProtocolVersionHeader(request);
  const text = await readBody(request);
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch (error) {
    return rpcResponse(
      jsonRpcErrorResponse(null, PARSE_ERROR, `Parse error: ${messageOf(error)}`),
    );
  }
  const response = await handleMessage(message, mcpServerOptions(options));
  if (response === null) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }
  return rpcResponse(response);
}
