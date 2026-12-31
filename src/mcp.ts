/**
 * The MCP stdio server (kaleidl/kaleidl-ts#126, kaleidl/kaleidl-ts#145,
 * kaleidl/kaleidl-ts#161, kaleidl/kaleidl-ts#162): `kaleidl mcp` speaks
 * the Model Context Protocol over stdio — newline-delimited JSON-RPC 2.0
 * on stdin/stdout, with no SDK and no new dependencies. It is dual-era:
 * the legacy initialize-based revisions (`2025-11-25` and earlier) and
 * the modern `2026-07-28` per-request-`_meta` revision
 * (`server/discover`, `resultType`) are both served by the shared
 * handlers. The tool registry (with its output schemas), resource
 * catalogue, prompt library, input handling and JSON-RPC handlers live in
 * the edge-safe `src/mcp-tools.ts`, shared with the hosted Streamable
 * HTTP endpoint (`POST /mcp` on the API worker, kaleidl/kaleidl-ts#154);
 * this module keeps the stdio line framing and the server's public
 * exports.
 *
 * CJS-safe like cli-core: no `import.meta` and no top-level await.
 */
import {
  handleMessage,
  jsonRpcErrorResponse,
  PARSE_ERROR,
  type McpServerOptions,
} from "./mcp-tools.js";

export * from "./mcp-tools.js";

/** The MCP stdio server core: one JSON-RPC message line in, one
 * response line out (or null for a notification). */
export interface McpServer {
  handleLine(line: string): Promise<string | null>;
}

export function createMcpServer(options: McpServerOptions): McpServer {
  return {
    async handleLine(line: string): Promise<string | null> {
      if (line.trim() === "") return null;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return JSON.stringify(
          jsonRpcErrorResponse(null, PARSE_ERROR, `Parse error: ${detail}`),
        );
      }
      const response = await handleMessage(message, options);
      return response === null ? null : JSON.stringify(response);
    },
  };
}
