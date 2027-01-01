/**
 * The hosted endpoint's MCP Server Card (SEP-2127, Extensions Track):
 * the static, pre-connection discovery document served at
 * `GET /mcp/server-card`. MCP reserves
 * `GET <streamable-http-url>/server-card`, and the hosted Streamable
 * HTTP URL is `https://api.kaleidl.org/mcp`, so the card lives at
 * `https://api.kaleidl.org/mcp/server-card`.
 *
 * A Server Card describes only what a client needs to discover and
 * connect to a remote server: identity, transport and protocol
 * versions. It never enumerates tools, resources or prompts — those
 * remain subject to runtime listing.
 *
 * Every field with a runtime equivalent is kept consistent with it:
 *
 * - `name` is the MCP Registry name (`io.github.kaleidl/kaleidl`,
 *   `package.json`'s `mcpName` and `server.json`'s `name`); its server
 *   name segment is `serverInfo.name` (`kaleidl`);
 * - `version` is the package version (`options.version` — the same
 *   value `/health` reports and `serverInfo.version` carries);
 * - `title`, `description`, `websiteUrl` and `repository` are
 *   `server.json`'s;
 * - the remote's `supportedProtocolVersions` is
 *   `MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS` — the exact list
 *   `server/discover` returns as `supportedVersions` (modern
 *   `2026-07-28` first, then the legacy Streamable HTTP revisions).
 *
 * The response carries the Server Card CORS block the SEP requires
 * (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods:
 * GET`, `Access-Control-Allow-Headers: Content-Type, If-None-Match`,
 * `Access-Control-Expose-Headers: ETag`), `Cache-Control: public,
 * max-age=3600` and a strong `ETag` (the SHA-256 of the exact body
 * bytes, quoted). An `If-None-Match` matching the ETag answers
 * `304 Not Modified` with no body (still the CORS, cache and ETag
 * headers). Other methods on the route are the router's 405.
 */
import { MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS } from "./mcp.js";

/** The Server Card JSON Schema URI the card's `$schema` declares. */
export const MCP_SERVER_CARD_SCHEMA =
  "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";

/** The Server Card media type (SEP-2127). */
export const MCP_SERVER_CARD_MIME_TYPE = "application/mcp-server-card+json";

/** The cache lifetime every Server Card response carries. */
export const MCP_SERVER_CARD_CACHE_CONTROL = "public, max-age=3600";

/** The server's MCP Registry name (reverse-DNS, the same value as
 * `package.json`'s `mcpName` and `server.json`'s `name`). */
export const MCP_SERVER_CARD_NAME = "io.github.kaleidl/kaleidl";

/** The card's human-readable title (the same value as `server.json`'s). */
export const MCP_SERVER_CARD_TITLE = "Kaleidl";

/** The card's description (the same value as `server.json`'s). */
export const MCP_SERVER_CARD_DESCRIPTION =
  "Validate, lint, label and explain MN 112 (LADL) profiles and document trees.";

/** The card's homepage (the same value as `server.json`'s). */
export const MCP_SERVER_CARD_WEBSITE_URL = "https://www.kaleidl.org";

/** The card's repository metadata (the same value as `server.json`'s
 * `repository`). */
export const MCP_SERVER_CARD_REPOSITORY = Object.freeze({
  url: "https://github.com/kaleidl/kaleidl-ts",
  source: "github",
  id: "1474170620",
});

/** The card's icons (the same value as `server.json`'s `icons`). */
export const MCP_SERVER_CARD_ICONS: readonly McpServerCardIcon[] = Object.freeze([
  Object.freeze({
    src: "https://www.kaleidl.org/favicon.svg",
    sizes: ["any"],
    mimeType: "image/svg+xml",
  }),
]);

/** The hosted Streamable HTTP MCP endpoint the card's remote names. */
export const MCP_SERVER_CARD_REMOTE_URL = "https://api.kaleidl.org/mcp";

/** The card's CORS headers — the SEP-2127 CORS requirements for a
 * hosted Server Card endpoint. */
export const MCP_SERVER_CARD_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET",
  "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
  "Access-Control-Expose-Headers": "ETag",
};

/** One remote endpoint of a Server Card (`remotes[]`). */
export interface McpServerCardRemote {
  type: "streamable-http";
  url: string;
  supportedProtocolVersions: string[];
}

/** One icon of a Server Card (`icons[]`). */
export interface McpServerCardIcon {
  src: string;
  sizes?: readonly string[];
  mimeType?: string;
  theme?: "light" | "dark";
}

/** The SEP-2127 Server Card document. */
export interface McpServerCard {
  $schema: string;
  name: string;
  version: string;
  title: string;
  description: string;
  websiteUrl: string;
  icons: { src: string; sizes: string[]; mimeType: string }[];
  repository: { url: string; source: string; id: string };
  remotes: McpServerCardRemote[];
}

/** The Server Card for the hosted endpoint at `version` (the package
 * version). The field order is fixed so the serialized body — and its
 * ETag — is deterministic. */
export function serverCard(version: string): McpServerCard {
  return {
    $schema: MCP_SERVER_CARD_SCHEMA,
    name: MCP_SERVER_CARD_NAME,
    version,
    title: MCP_SERVER_CARD_TITLE,
    description: MCP_SERVER_CARD_DESCRIPTION,
    websiteUrl: MCP_SERVER_CARD_WEBSITE_URL,
    icons: MCP_SERVER_CARD_ICONS.map((icon) => ({ ...icon, sizes: icon.sizes ? [...icon.sizes] : undefined })),
    repository: { ...MCP_SERVER_CARD_REPOSITORY },
    remotes: [
      {
        type: "streamable-http",
        url: MCP_SERVER_CARD_REMOTE_URL,
        supportedProtocolVersions: [...MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS],
      },
    ],
  };
}

/** The Server Card body as the exact JSON text the endpoint serves. */
export function serverCardJson(version: string): string {
  return JSON.stringify(serverCard(version));
}

/** The strong ETag of a Server Card body: the quoted lowercase hex
 * SHA-256 of the exact body bytes. */
export async function serverCardEtag(body: string): Promise<string> {
  const bytes = new TextEncoder().encode(body);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `"${hex}"`;
}

/** The weak comparison form of one entity tag (RFC 9110: `If-None-Match`
 * uses the weak comparison function, so the `W/` prefix is ignored). */
function weakTag(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith("W/") ? trimmed.slice(2) : trimmed;
}

/** Splits an `If-None-Match` header value into its entity tags: commas
 * inside quoted tags do not separate tags. */
function entityTags(header: string): string[] {
  const tags: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of header) {
    if (char === '"') {
      quoted = !quoted;
      current += char;
    } else if (char === "," && !quoted) {
      if (current.trim() !== "") tags.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") tags.push(current.trim());
  return tags;
}

/** True when an `If-None-Match` header value matches `etag` — `*`, or a
 * listed tag equal under the weak comparison function. */
export function ifNoneMatchMatches(header: string | null, etag: string): boolean {
  if (header === null) return false;
  const target = weakTag(etag);
  return entityTags(header).some(
    (candidate) => candidate === "*" || weakTag(candidate) === target,
  );
}

/** Handles one `GET /mcp/server-card` request: the Server Card body with
 * its CORS, caching and ETag headers, or `304 Not Modified` with no body
 * when `If-None-Match` matches the ETag. */
export async function handleServerCard(request: Request, version: string): Promise<Response> {
  const body = serverCardJson(version);
  const etag = await serverCardEtag(body);
  const headers: Record<string, string> = {
    ...MCP_SERVER_CARD_CORS_HEADERS,
    "Cache-Control": MCP_SERVER_CARD_CACHE_CONTROL,
    ETag: etag,
  };
  if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": MCP_SERVER_CARD_MIME_TYPE, ...headers },
  });
}
