# MCP server (`kaleidl mcp`)

`kaleidl mcp` runs a Model Context Protocol (MCP) server over stdio so
agents and AI tools can validate, lint, label and explain MN 112 (LADL)
profiles and content trees, lint a content tree on its own, get an
error-tolerant label report, and browse the built-in convention and
Metanorma flavor profile catalogues. It ships in the `kaleidl` package
itself — no SDK, no extra dependencies, no network: everything runs
locally over the same engine and loaders as the CLI. The Cloudflare
Worker in `worker/` serves the same twelve tools, resources, prompts and
completions over MCP Streamable HTTP at `POST /mcp`
([Hosted MCP endpoint](#hosted-mcp-endpoint)).

Every tool declares a `title` and a JSON Schema 2020-12 `outputSchema`;
a successful `tools/call` result carries its payload both as the
backwards-compatible text content item and as `structuredContent`
([Structured output](#structured-output)). The static catalogues are
exposed as MCP **resources** (`kaleidl://sequences`,
`kaleidl://conventions`, `kaleidl://flavors` and the per-id templates
under `kaleidl://conventions/{id}` and `kaleidl://flavors/{id}`) and
three worked **prompts** (`label-document`, `validate-profile`,
`choose-profile`) are available. The four labeling tools also declare an
**MCP Apps** view (`ui://kaleidl/label-manifest.html`) that hosts
supporting the extension render the tool result in
([MCP Apps](#mcp-apps)); the capabilities advertise the extension
(`capabilities.extensions["io.modelcontextprotocol/ui"] = {}`) in both
eras ([Extension negotiation](#extension-negotiation)). The server
declares the `completions` capability and answers `completion/complete`
with prefix-filtered ids for the resource templates and prompt arguments
([Completion](#completion)). The hosted endpoint also serves an
[SEP-2127 Server Card](#server-card) at `GET /mcp/server-card`.

## Running

```sh
npx -y kaleidl mcp
```

Or, with the package installed, `kaleidl mcp`. The process reads
newline-delimited JSON-RPC 2.0 messages from stdin and writes responses
to stdout until stdin closes, then exits 0. stdout carries protocol
messages only; a client may write logs and errors to stderr.

## Hosted MCP endpoint

The Cloudflare Worker in `worker/` (the hosted API) also serves the same
twelve tools, resources, prompts and completions over MCP Streamable HTTP at
`POST /mcp`.

> **Availability:** `https://api.kaleidl.org/mcp` is available **when
> the hosted API is deployed** — the Worker's `api.kaleidl.org` custom
> domain is owner-gated on DNS and is not live yet. Until then, run the
> Worker yourself with Wrangler (`cd worker && npx wrangler dev`, then
> `http://localhost:8787/mcp`) or deploy it to your own Cloudflare
> account (`cd worker && npx wrangler deploy` — see
> [`worker/README.md`](../worker/README.md)).

The endpoint is a **dual-era, stateless** Streamable HTTP MCP server:
it serves both the modern `2026-07-28` revision and the legacy
initialize-based Streamable HTTP revisions.

- **Transport**: MCP Streamable HTTP (JSON-RPC 2.0). Every JSON-RPC
  request or notification is its own `POST /mcp`. A request is answered
  with `Content-Type: application/json` (a single JSON-RPC response;
  no SSE stream is opened); a notification (`notifications/initialized`,
  or any message without an `id`) is answered `202 Accepted` with an
  empty body. The `Accept` header may list `application/json` and
  `text/event-stream`; the endpoint always answers JSON.
- **Protocol versions**: dual-era. Legacy revisions `2025-11-25`,
  `2025-06-18` and `2025-03-26` are negotiated by `initialize`, which
  echoes the requested revision when it is one of these and answers
  `2025-11-25` (the newest legacy revision) otherwise. The modern
  revision `2026-07-28` is served statelessly from per-request `_meta`
  ([2026-07-28 over Streamable HTTP](#2026-07-28-over-streamable-http)):
  `server/discover`, `resultType`, `Mcp-Method`/`Mcp-Name` headers and
  `ttlMs`/`cacheScope` caching. The earlier `2024-11-05` revision uses
  the deprecated HTTP+SSE transport and is not served.
- **`MCP-Protocol-Version` header**: on a legacy request, validated when
  present — an unsupported value (including `2024-11-05`) answers
  `400 Bad Request` with the Worker's error envelope
  (`KALEIDL_INVALID_REQUEST`); an absent header is treated as
  `2025-03-26`, the spec's compatibility default. On a `2026-07-28`
  request the header is required and must match the body's
  `_meta["io.modelcontextprotocol/protocolVersion"]` (missing or
  mismatched → `400` with JSON-RPC `HeaderMismatch` `-32020`).
- **No sessions, no server-initiated stream**: no `Mcp-Session-Id` is
  minted (a client-sent one, and `Last-Event-ID`, are ignored), and
  `GET /mcp` and `DELETE /mcp` answer `405` with `Allow: POST`.
- **MCP Apps extension negotiation**: both eras advertise the MCP Apps
  extension in `capabilities.extensions`:
  `"extensions": { "io.modelcontextprotocol/ui": {} }` (the 2026-07-28
  extensions framework, SEP-1724 /
  `basic/versioning#extension-negotiation`; see
  [Extension negotiation](#extension-negotiation)). A client
  advertises its side in its own capabilities
  (`io.modelcontextprotocol/ui: { mimeTypes: ["text/html;profile=mcp-app"] }`);
  the tool `_meta.ui.resourceUri` metadata is static and never gated on
  the client's capabilities.
- **MCP Server Card**: `GET /mcp/server-card` serves the SEP-2127
  Server Card (`application/mcp-server-card+json`) — the static
  pre-connection discovery document for `https://api.kaleidl.org/mcp`
  ([Server Card](#server-card)).
- **Same tools, resources, prompts and completions, same semantics as
  stdio**: `initialize`, `ping`, `tools/list`, `tools/call`,
  `resources/list`, `resources/read`, `resources/templates/list`,
  `prompts/list`, `prompts/get` and `completion/complete` (the legacy
  era) and `server/discover`, `ping`, `tools/list`, `tools/call`,
  `resources/list`, `resources/read`, `resources/templates/list`,
  `prompts/list`, `prompts/get` and `completion/complete` (the modern
  era) handle the exact twelve tools, resources, prompts and completions
  of `kaleidl mcp` (`src/mcp-tools.ts` is shared by both servers). LML
  profiles are loaded in the Worker's wasm core (the same
  `compile_profile` parse behind `POST /label`); the shared handlers
  label the tree with the package's pure engine. Legacy: JSON-RPC parse
  errors (`-32700`) and invalid requests (`-32600`) answer HTTP `400`
  with a JSON-RPC error body; method-not-found (`-32601`), invalid
  params (`-32602`) and internal errors (`-32603`) answer HTTP `200`
  with a JSON-RPC error response; tool failures are `isError: true`
  tool results, exactly as over stdio. Modern (`2026-07-28`): unknown
  methods answer HTTP `404` with `-32601`; missing or mismatched
  headers answer `400` with `-32020`; an unsupported version answers
  `400` with `-32022`; a request missing a required `_meta` field
  answers `400` with `-32602`; invalid params — including an unknown
  resource, prompt or completion reference or argument — answer `400`
  with `-32602`.
- **Same body cap and CORS as the REST routes**: 1 MiB request bodies
  (`413` `KALEIDL_PAYLOAD_TOO_LARGE`), permissive CORS headers on every
  response (`Access-Control-Allow-Headers: content-type,
  mcp-protocol-version, mcp-method, mcp-name`), and `OPTIONS` preflights
  answer `204`. The endpoint is public and credential-free, so every
  `Origin` is accepted (no origin is rejected with 403 — wildcard CORS
  is intentional).

A remote MCP client takes the endpoint URL directly. For a local
`npx wrangler dev` Worker, with Claude Code:

```sh
claude mcp add --transport http kaleidl http://localhost:8787/mcp
```

### curl

`initialize` answers the negotiated revision, the capabilities
(`{ tools: { listChanged: false }, resources: { listChanged: false },
prompts: { listChanged: false }, completions: {},
extensions: { "io.modelcontextprotocol/ui": {} } }`) and the server
info:

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-06-18' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
# {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false},"resources":{"listChanged":false},"prompts":{"listChanged":false},"completions":{},"extensions":{"io.modelcontextprotocol/ui":{}}},"serverInfo":{"name":"kaleidl","version":"..."},"instructions":"..."}}
```

`notifications/initialized` is a notification — `202 Accepted` with no
body:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'
# 202
```

`tools/list` returns the twelve tools; `tools/call` runs one:

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# label_document with the testsuite's golden profile and tree
jq -n --rawfile profile vectors/profiles/iso_iec_label_style.lml \
      --slurpfile document vectors/documents/golden-tree.json \
  '{jsonrpc: "2.0", id: 3, method: "tools/call",
    params: {name: "label_document",
             arguments: {profile: $profile, document: $document[0]}}}' |
  curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
    -H 'content-type: application/json' \
    --data-binary @-
# {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\"scope\":{\"assignment\":\"1\",\"reference\":\"Clause 1\"},...}"}],"structuredContent":{"scope":{"assignment":"1","reference":"Clause 1"},...}}}
```

The catalogue resources, prompts and completions are JSON-RPC methods too:

```sh
# list resources, read one, list the per-id templates
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"resources/list"}'
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":5,"method":"resources/read","params":{"uri":"kaleidl://conventions/ietf-rfc"}}'
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":6,"method":"resources/templates/list"}'
# list the three worked prompts and render one
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":7,"method":"prompts/list"}'
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":8,"method":"prompts/get","params":{"name":"choose-profile","arguments":{"use_case":"IETF RFC numbering"}}}'
# complete a resource-template id and a prompt argument
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":9,"method":"completion/complete","params":{"ref":{"type":"ref/resource","uri":"kaleidl://conventions/{id}"},"argument":{"name":"id","value":"i"}}}'
# {"jsonrpc":"2.0","id":9,"result":{"completion":{"values":["ietf-rfc","ieee-sa"],"total":2,"hasMore":false}}}
```

### curl: 2026-07-28 over Streamable HTTP

A `2026-07-28` client sends its protocol version and client metadata in
each request's `_meta` and mirrors them in the `MCP-Protocol-Version`,
`Mcp-Method` and `Mcp-Name` headers. `server/discover` answers the
server's versions, capabilities, identity and caching hints:

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: server/discover' \
  -d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
# {"jsonrpc":"2.0","id":1,"result":{"resultType":"complete","supportedVersions":["2026-07-28","2025-11-25","2025-06-18","2025-03-26"],"capabilities":{"tools":{"listChanged":false},"resources":{"listChanged":false},"prompts":{"listChanged":false},"completions":{},"extensions":{"io.modelcontextprotocol/ui":{}}},"instructions":"...","ttlMs":3600000,"cacheScope":"public","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"kaleidl","version":"..."}}}}
```

`tools/call` also carries `Mcp-Name` (the tool name):

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: tools/call' \
  -H 'Mcp-Name: get_convention' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_convention","arguments":{"id":"ietf-rfc"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
# {"jsonrpc":"2.0","id":2,"result":{"resultType":"complete","content":[{"type":"text","text":"{\"id\":\"ietf-rfc\",...}"}],"structuredContent":{"id":"ietf-rfc","title":"IETF RFC",...},"_meta":{"io.modelcontextprotocol/serverInfo":{"name":"kaleidl","version":"..."}}}}
```

`resources/read` and `prompts/get` carry `Mcp-Name` too (the `uri` and
the prompt `name`), and the list/read results are cacheable.
`completion/complete` needs only `Mcp-Method` (no `Mcp-Name`) and its
result carries no caching hints:

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: resources/read' \
  -H 'Mcp-Name: kaleidl://conventions/ietf-rfc' \
  -d '{"jsonrpc":"2.0","id":3,"method":"resources/read","params":{"uri":"kaleidl://conventions/ietf-rfc","_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
# {"jsonrpc":"2.0","id":3,"result":{"resultType":"complete","contents":[{"uri":"kaleidl://conventions/ietf-rfc","mimeType":"application/json","text":"{\"id\":\"ietf-rfc\",...}"}],"ttlMs":300000,"cacheScope":"public","_meta":{"io.modelcontextprotocol/serverInfo":{"name":"kaleidl","version":"..."}}}}

curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: completion/complete' \
  -d '{"jsonrpc":"2.0","id":4,"method":"completion/complete","params":{"ref":{"type":"ref/prompt","name":"choose-profile"},"argument":{"name":"use_case","value":"iso"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
# {"jsonrpc":"2.0","id":4,"result":{"resultType":"complete","completion":{"values":["iso"],"total":1,"hasMore":false},"_meta":{"io.modelcontextprotocol/serverInfo":{"name":"kaleidl","version":"..."}}}}
```

### Server Card

The hosted endpoint serves an **MCP Server Card** ([SEP-2127](https://modelcontextprotocol.io/seps/2127-mcp-server-cards), Extensions Track) at `GET /mcp/server-card` — the reserved `<streamable-http-url>/server-card` location for `https://api.kaleidl.org/mcp`. It is a static, pre-connection discovery document (`Content-Type: application/mcp-server-card+json`) conforming to `https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json`.

```sh
curl -sS https://api.kaleidl.org/mcp/server-card
```

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  "name": "io.github.kaleidl/kaleidl",
  "version": "0.1.34",
  "title": "Kaleidl",
  "description": "Validate, lint, label and explain MN 112 (LADL) profiles and document trees.",
  "websiteUrl": "https://www.kaleidl.org",
  "icons": [
    {
      "src": "https://www.kaleidl.org/favicon.svg",
      "sizes": ["any"],
      "mimeType": "image/svg+xml"
    }
  ],
  "repository": {
    "url": "https://github.com/kaleidl/kaleidl-ts",
    "source": "github",
    "id": "1474170620"
  },
  "remotes": [
    {
      "type": "streamable-http",
      "url": "https://api.kaleidl.org/mcp",
      "supportedProtocolVersions": [
        "2026-07-28",
        "2025-11-25",
        "2025-06-18",
        "2025-03-26"
      ]
    }
  ]
}
```

- The card describes only identity, transport, protocol versions and icons. It does not enumerate tools, resources or prompts — those stay with `tools/list`, `resources/list` and `prompts/list`.
- Every field with a runtime equivalent agrees with the running server: `name` is the MCP Registry name (`package.json`'s `mcpName`, `server.json`'s `name`; its server-name segment is `serverInfo.name`, `kaleidl`), `version` is the package version (`/health`, `serverInfo.version`), `title` / `description` / `websiteUrl` / `icons` / `repository` are `server.json`'s, and the remote's `supportedProtocolVersions` is the exact `supportedVersions` list `server/discover` returns (modern `2026-07-28` first, then the legacy Streamable HTTP revisions).
- Response headers: the SEP-2127 CORS block (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET`, `Access-Control-Allow-Headers: Content-Type, If-None-Match`, `Access-Control-Expose-Headers: ETag`), `Cache-Control: public, max-age=3600`, and a strong `ETag` (the SHA-256 of the exact body).
- Conditional requests: send the `ETag` back in `If-None-Match`; a match (including the weak `W/` form, an entity-tag list, or `*`) answers `304 Not Modified` with no body (still the CORS, cache and ETag headers). `POST`, `DELETE` and other methods on `/mcp/server-card` answer `405` with `Allow: GET`.

## Client configuration

The server is a plain stdio MCP server: a `command` and its `args`.

### Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "kaleidl": {
      "command": "npx",
      "args": ["-y", "kaleidl", "mcp"]
    }
  }
}
```

### Claude Code

Add it with the CLI:

```sh
claude mcp add kaleidl -- npx -y kaleidl mcp
```

or in a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "kaleidl": {
      "command": "npx",
      "args": ["-y", "kaleidl", "mcp"]
    }
  }
}
```

### Any stdio client

Spawn `npx -y kaleidl mcp` and speak newline-delimited JSON-RPC 2.0:
write one JSON message per line on stdin, read one response per line on
stdout. A minimal session from a shell:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"demo","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | npx -y kaleidl mcp
```

## Protocol notes

`kaleidl mcp` is **dual-era**: it speaks both the legacy
initialize-based revisions and the modern `2026-07-28` revision, and
selects the era per request (see [MCP 2026-07-28](#mcp-2026-07-28-dual-era)).
The legacy shapes below are unchanged for existing clients.

| Revision | Era | Selected by | `kaleidl mcp` (stdio) | hosted `POST /mcp` |
| --- | --- | --- | --- | --- |
| `2026-07-28` | modern | per-request `_meta` (probe `server/discover`) | yes | yes |
| `2025-11-25` | legacy | `initialize` | yes | yes |
| `2025-06-18` | legacy | `initialize` | yes (fallback) | yes |
| `2025-03-26` | legacy | `initialize` | yes | yes (assumed when the header is absent) |
| `2024-11-05` | legacy | `initialize` | yes | no (HTTP+SSE transport not served) |

- **Transport**: newline-delimited JSON-RPC 2.0 over stdio. One message
  per line; a message split across reads is reassembled; blank lines are
  ignored. JSON-RPC batch arrays are not supported (MCP does not use
  them) and are answered with invalid request (-32600).
- **Notifications** (messages without an `id`, including
  `notifications/initialized`) are never answered.
- **`initialize`**: echoes the client's `protocolVersion` when it is one
  the server speaks — `2025-11-25`, `2025-06-18`, `2025-03-26` or
  `2024-11-05` — and answers `2025-06-18` otherwise. The result carries
  `capabilities: { tools: {}, resources: { listChanged: false },
  prompts: { listChanged: false }, completions: {},
  extensions: { "io.modelcontextprotocol/ui": {} } }`, `serverInfo: {
  name: "kaleidl", version }` (the package version) and a short
  `instructions` string.
- **`ping`** answers `{}`.
- **`tools/list`** returns the twelve tools below. Every tool declares
  a `title`, a JSON Schema `inputSchema` (`additionalProperties: false`),
  a JSON Schema 2020-12 `outputSchema` (root `type: "object"`, the shape
  of its `structuredContent`) and
  `annotations: { readOnlyHint: true, idempotentHint: true,
  openWorldHint: false }` — all tools are read-only, idempotent and
  closed-world (no filesystem or network access; inputs are source
  text). The four labeling tools also carry
  `_meta.ui.resourceUri` ([MCP Apps](#mcp-apps)).
- **`tools/call`** takes `{ "name": string, "arguments": object }`. A
  success carries `structuredContent` equal to the JSON payload in the
  text content item; a tool error carries `isError: true` and the
  `CODE: message` text item and no `structuredContent`.
- **`resources/list`** returns the four static resources (the three
  JSON catalogues and the bundled MCP App view page),
  **`resources/templates/list`** the two per-id templates and
  **`resources/read`** takes `{ "uri": string }` ([Resources](#resources)).
- **`prompts/list`** returns the three worked prompts and
  **`prompts/get`** takes `{ "name": string, "arguments"?: object }`
  ([Prompts](#prompts)).
- **`completion/complete`** takes `{ "ref": object, "argument": { "name":
  string, "value": string }, "context"?: object }` and answers
  `{ "completion": { "values": [...], "total": n, "hasMore": bool } }`
  ([Completion](#completion)).

### MCP 2026-07-28 (dual era)

The `2026-07-28` revision makes MCP stateless: there is no `initialize`
handshake and no session. A request declares its protocol version,
client capabilities and optional client info in `params._meta`; the
server accepts or rejects each request independently and answers with
`resultType: "complete"`.

- **Era selection**: a message whose `params._meta` carries any reserved
  `io.modelcontextprotocol/*` key is served under the modern semantics.
  An `initialize` request — or any message without modern `_meta`, as
  legacy clients send after `initialize` — keeps the legacy semantics
  and response shape on the same process. Both eras can be used
  concurrently on one `kaleidl mcp` process.
- **Per-request `_meta`**:

  | Key | Required | Meaning |
  | --- | --- | --- |
  | `io.modelcontextprotocol/protocolVersion` | yes | `"2026-07-28"` |
  | `io.modelcontextprotocol/clientCapabilities` | yes | client capabilities object (may be `{}`) |
  | `io.modelcontextprotocol/clientInfo` | no | `{ name, version }` |

  A modern request missing a required `_meta` field is invalid params
  (`-32602`). An unsupported version — including a legacy revision
  named in `_meta` — is `UnsupportedProtocolVersionError` (`-32022`):
  `data.supported` lists every revision the server speaks (modern first)
  and `data.requested` the rejected one:

  ```json
  {
    "jsonrpc": "2.0",
    "id": 1,
    "error": {
      "code": -32022,
      "message": "Unsupported protocol version",
      "data": {
        "supported": ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"],
        "requested": "1900-01-01"
      }
    }
  }
  ```

- **`server/discover`** (mandatory in `2026-07-28`) returns the
  supported versions, capabilities, `instructions`,
  `_meta["io.modelcontextprotocol/serverInfo"]` and the caching hints
  `ttlMs` (`3600000`) and `cacheScope` (`"public"`). On stdio,
  `supportedVersions` is `["2026-07-28", "2025-11-25", "2025-06-18",
  "2025-03-26", "2024-11-05"]`; the hosted endpoint (which does not
  serve the 2024-11-05 HTTP+SSE transport) omits `2024-11-05`. It is
  also the stdio backward-compatibility probe: a dual-era client sends
  `server/discover` with modern `_meta` and gets a `DiscoverResult`.
- **`resultType` and `_meta`**: every 2026-era result carries
  `resultType: "complete"` and `_meta["io.modelcontextprotocol/serverInfo"]`
  = `{ "name": "kaleidl", "version": <package version> }`. The cacheable
  list and read results (`server/discover`, `tools/list`,
  `resources/list`, `resources/templates/list`, `resources/read`,
  `prompts/list`) also carry `ttlMs` and `cacheScope`; the lists are
  returned in a deterministic order (the fixed registry order).
  `tools/call` keeps the same text `content` items and adds
  `structuredContent` (matching the tool's `outputSchema`; a tool error
  keeps `isError: true` and no `structuredContent`), wrapped with
  `resultType` and `_meta`:

  ```json
  {
    "jsonrpc": "2.0",
    "id": 2,
    "result": {
      "resultType": "complete",
      "content": [{ "type": "text", "text": "{\"valid\":true,\"instances\":5,\"errors\":[]}" }],
      "structuredContent": { "valid": true, "instances": 5, "errors": [] },
      "_meta": {
        "io.modelcontextprotocol/serverInfo": { "name": "kaleidl", "version": "0.1.34" }
      }
    }
  }
  ```

  `resources/read` returns `{ contents }` with `ttlMs` and `cacheScope`;
  `prompts/list` returns `{ prompts }` with `ttlMs` and `cacheScope`, and
  `prompts/get` returns `{ description, messages }` without caching hints.
  `completion/complete` returns `{ completion }` without caching hints
  either: the `2026-07-28` completion spec does not mark completion
  results cacheable.

- **Modern methods**: `server/discover`, `ping`, `tools/list`,
  `tools/call`, `resources/list`, `resources/read`,
  `resources/templates/list`, `prompts/list`, `prompts/get` and
  `completion/complete`. `ping` answers `{ "resultType": "complete",
  "_meta": { … } }`. Any other method — including `initialize` — is
  unknown (`-32601`); over Streamable HTTP that is HTTP `404`.
- **Streamable HTTP headers** (hosted endpoint): a modern `POST /mcp`
  must carry `MCP-Protocol-Version` (matching `_meta`),
  `Mcp-Method` (matching the body `method`) and, for `tools/call`,
  `resources/read` and `prompts/get`, `Mcp-Name` (matching
  `params.name`, or `params.uri` for `resources/read`; a non-header-safe
  value is sent in the `=?base64?…?=` sentinel form and decoded before
  comparing). `completion/complete` needs no `Mcp-Name` header. A
  missing, malformed or mismatched header is HTTP `400` with JSON-RPC
  `HeaderMismatch` (`-32020`). An unsupported version is HTTP `400`
  with `-32022`; a missing required `_meta` field is HTTP `400` with
  `-32602`; an unknown method is HTTP `404` with `-32601`.

### Errors

Protocol failures are JSON-RPC error responses:

| Code | Meaning |
| --- | --- |
| `-32700` | Parse error — the line is not JSON (response `id` is `null`); HTTP `400` |
| `-32600` | Invalid request — not a single JSON-RPC 2.0 request object; HTTP `400` |
| `-32601` | Method not found — an unknown method; HTTP `200` on legacy revisions, `404` on `2026-07-28` |
| `-32602` | Invalid params — an unknown tool, an undeclared argument, a missing required argument or a wrong argument type; an unknown resource or prompt, an unknown prompt argument or a missing required prompt argument; an unknown completion reference (prompt name, resource template or ref type), an unknown completion argument or a malformed `completion/complete` request; also a 2026-era request missing a required `_meta` field; HTTP `200` on legacy revisions, `400` on `2026-07-28` |
| `-32020` | `HeaderMismatch` (`2026-07-28` over Streamable HTTP) — `MCP-Protocol-Version`, `Mcp-Method` or `Mcp-Name` missing, malformed or not matching the request body; HTTP `400` |
| `-32022` | `UnsupportedProtocolVersion` (`2026-07-28`) — the requested protocol version is not one the server speaks; `data.supported` lists the supported versions; HTTP `400` on `POST /mcp` |

`-32021` `MissingRequiredClientCapability` is defined by `2026-07-28`
for servers that need a client capability; Kaleidl's tools need none, so
it is never emitted.

A tool that fails while running — a profile that does not load, a
document that does not label, an element with no label, an unknown
catalogue id — is **not** a protocol error. Per MCP it is a successful
`tools/call` result with `isError: true` and a single text content item
`CODE: message`:

```json
{
  "jsonrpc": "2.0",
  "id": 6,
  "result": {
    "content": [{ "type": "text", "text": "KALEIDL_NO_LABEL: element \"doc\" has no label under this profile" }],
    "isError": true
  }
}
```

The codes are the Precono diagnostic codes (`KALEIDL_PARSE_ERROR`,
`KALEIDL_RESOLUTION_ERROR`, `KALEIDL_SEQUENCE_EXHAUSTED`,
`KALEIDL_ERROR`; an LML grammar parse failure is `KALEIDL_PARSE_ERROR`)
plus tool codes from `explain_label`: `KALEIDL_UNKNOWN_ELEMENT` (no
element with that id is in the document) and `KALEIDL_NO_LABEL` (the
element is in the document but the profile does not label it), and from
the catalogue lookups: `KALEIDL_UNKNOWN_CONVENTION` (`get_convention`
with an id not in the convention library) and `KALEIDL_UNKNOWN_FLAVOR`
(`get_flavor` with an id not in the Metanorma flavor corpus).

A `resources/read` of an unknown resource (including an unknown profile
id) is a JSON-RPC invalid params error `-32602` with message
`Resource not found` and `data: { "uri": <requested uri> }` (the
2026-07-28 revision changed resource-not-found from `-32002` to
`-32602`). An unknown prompt, an undeclared prompt argument, a
non-string argument or a missing required prompt argument is `-32602`
as well. A `completion/complete` with an unknown prompt name, an
unknown resource template, an unknown argument name, an unknown ref
type or a malformed request is `-32602` too.

### Results

A successful tool result carries one text content item whose text is the
JSON value of the payload documented per tool below, and a
`structuredContent` field holding that same JSON object — see
[Structured output](#structured-output). For example `tools/call` for
`validate_profile` returns (legacy era):

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "{\"valid\":true,\"instances\":5,\"errors\":[]}" }],
    "structuredContent": { "valid": true, "instances": 5, "errors": [] }
  }
}
```

`validate_profile` reports an invalid profile as a **successful** result
with `"valid": false` — never as `isError` — so a client can inspect the
errors programmatically.

### Structured output

Every tool advertises a `title` and an `outputSchema` — a JSON Schema
2020-12 (`$schema: https://json-schema.org/draft/2020-12/schema`) object
schema with root `type: "object"` describing exactly what the tool
returns. A successful `tools/call` result (in both protocol eras)
carries:

- `content`: one `{ "type": "text", "text": "<serialized JSON>" }` item,
  unchanged for backwards compatibility;
- `structuredContent`: the same JSON object, conforming to the tool's
  `outputSchema`.

A **tool execution error** (a profile that does not load, a document
that does not label, an unknown catalogue id, a missing label) keeps its
existing shape — `isError: true` and a single text content item
`CODE: message` — and carries **no** `structuredContent`: the error
text does not conform to `outputSchema`.

Per-tool `title`s and output shapes (each `outputSchema` is the JSON
Schema form of this shape):

| Tool | Title | `structuredContent` |
| --- | --- | --- |
| `validate_profile` | Validate profile | `{ valid, instances?, errors: [{ code, message }] }` |
| `lint_profile` | Lint profile | `{ findings: [{ code, severity, instance, message }] }` |
| `label_document` | Label document | `{ <element id>: { assignment, reference } }` |
| `format_lml` | Format LML | `{ lml }` |
| `list_sequences` | List built-in sequences | `{ sequences: [{ name, type, preview }] }` |
| `explain_label` | Explain label | `{ assignment, reference, hierarchical, sequence_value, position, labeller_id, anchor }` |
| `lint_document` | Lint document | `{ findings: [{ code, severity, element, message }] }` |
| `label_report` | Label report | `{ labels, anchors, errors: [{ element, code, message }] }` |
| `list_conventions` | List convention profiles | `{ conventions: [{ id, title, description }] }` |
| `get_convention` | Get convention profile | `{ id, title, description, lml, yaml }` |
| `list_flavors` | List Metanorma flavor profiles | `{ flavors: [{ id, title, description }] }` |
| `get_flavor` | Get Metanorma flavor profile | `{ id, title, description, lml, yaml }` |

The four labeling tools — `label_document`, `explain_label`,
`lint_document` and `label_report` — also declare
`_meta: { "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }`,
the MCP Apps view described in [MCP Apps](#mcp-apps). Every other tool
carries no `_meta`. A host that does not support the MCP Apps extension
ignores `_meta` and shows the unchanged text and `structuredContent`
result.

## Tools

Common arguments:

- `profile` (string, required) — the profile **source text**: an LML
  document by default, or a YAML realization when `format` is `"yaml"`.
  LML `import` statements need a base directory, which source text does
  not have: a multi-file profile fails with a `KALEIDL_PARSE_ERROR`
  explaining this (use the CLI's file-based `kaleidl label` /
  `kaleidl to-lml` for those).
- `format` (`"lml"` | `"yaml"`, optional, default `"lml"`).
- `document` (object or JSON string, required by the labeling and
  document-lint tools) — the content tree in the testsuite vectors'
  shape: a `{ "root": … }` object or the bare element carrying `id`,
  `type`, `context`, `definition`, `number`, `target` and `children`.
- `labels` (object of strings, optional) — host label vocabulary:
  `{ key: Fluent pattern }` entries merged over the default English
  vocabulary for `{token}` placeholders in templates.

The examples below use this YAML profile and document:

```yaml
schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Minimal"
    contexts: [{ref: ClauseContext}]
    labellers: [{ref: ClauseLabeller}]
- name: ClauseContext
  type: LabelContext
  properties: { name: clause }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: ClauseGlobalTemplate
  type: LabelTemplate
  properties: { pattern: "{clause} %n" }
- name: ClauseLabeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: ClauseContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [{ref: ClauseTemplate}]
    global_template: [{ref: ClauseGlobalTemplate}]
```

```json
{
  "root": {
    "type": "document",
    "id": "doc",
    "context": "ClauseContext",
    "children": [
      { "type": "clause", "id": "c1" },
      { "type": "clause", "id": "c2" }
    ]
  }
}
```

### `validate_profile`

Load the profile and report whether it is valid, how many instances it
declares and every error it raises.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "validate_profile",
    "arguments": { "profile": "schema: nope\ninstances: []\n", "format": "yaml" }
  }
}
```

The payload is `{ valid, instances?, errors: [{ code, message }] }`:

```json
{ "valid": false, "errors": [{ "code": "KALEIDL_PARSE_ERROR", "message": "unsupported schema \"nope\"; expected \"mn112/1\"" }] }
```

A valid profile answers:

```json
{ "valid": true, "instances": 5, "errors": [] }
```

### `lint_profile`

Lint the profile: instances no path from the style reaches, contexts no
labeller labels in, labellers without a template, duplicate labeller
ids, and sequences shadowing a built-in.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "lint_profile",
    "arguments": { "profile": "<yaml text>", "format": "yaml" }
  }
}
```

Payload: `{ findings: [{ code, severity, instance, message }] }`, ordered
most severe first. A profile with an unreferenced template answers:

```json
{
  "findings": [
    {
      "code": "unreachable_instance",
      "severity": "warning",
      "instance": "UnusedTemplate",
      "message": "LabelTemplate \"UnusedTemplate\" is not reachable from the style — no context, labeller or template references it"
    }
  ]
}
```

A profile that does not load is a tool error (`isError: true`).

### `label_document`

Label the content tree and return the labels keyed by element id — the
same JSON shape as `kaleidl label --format json`.

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "tools/call",
  "params": {
    "name": "label_document",
    "arguments": {
      "profile": "<yaml text>",
      "format": "yaml",
      "document": { "root": { "type": "document", "id": "doc", "context": "ClauseContext", "children": [{ "type": "clause", "id": "c1" }] } }
    }
  }
}
```

Payload:

```json
{ "c1": { "assignment": "1", "reference": "Clause 1" } }
```

The `labels` argument overrides vocabulary tokens:

```json
{ "labels": { "clause": "Article" } }
```

gives `{ "c1": { "assignment": "1", "reference": "Article 1" } }`.

`label_document` returns only the labels map (the shape of
`kaleidl label --format json`); use `label_report` for the labels,
anchors and per-element errors together, or `explain_label` for one
element's anchor.

### `format_lml`

Print the canonical LML realization of the profile.

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "method": "tools/call",
  "params": {
    "name": "format_lml",
    "arguments": { "profile": "<yaml text>", "format": "yaml" }
  }
}
```

Payload: `{ "lml": "instance Style < LabelStyle {\n…" }`.

### `list_sequences`

List the built-in MN 112 sequences — the 34 default sequences of the
shared `mn112-builtins/1` definitions — with the name a profile's
`sequence` reference uses, the model type and a preview of the first
five values.

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "tools/call",
  "params": { "name": "list_sequences", "arguments": {} }
}
```

Payload (abridged):

```json
{
  "sequences": [
    { "name": "DecimalNumericSequence", "type": "NumericSequence", "preview": ["1", "2", "3", "4", "5"] },
    { "name": "RomanUpperNumericSequence", "type": "NumericSequence", "preview": ["I", "II", "III", "IV", "V"] },
    { "name": "CyrillicUpperCharacterSequence", "type": "CharacterSequence", "preview": ["А", "Б", "В", "Г", "Д"] }
  ]
}
```

### `explain_label`

Explain the label the profile gives one element: its manifest record —
`assignment`, `reference`, `hierarchical`, `sequence_value`, `position`,
`labeller_id` and `anchor` (the same record as
`kaleidl label --format manifest`).

```json
{
  "jsonrpc": "2.0",
  "id": 6,
  "method": "tools/call",
  "params": {
    "name": "explain_label",
    "arguments": { "profile": "<yaml text>", "format": "yaml", "document": { "root": { "…": "…" } }, "element_id": "c1" }
  }
}
```

Payload:

```json
{
  "assignment": "1",
  "reference": "Clause 1",
  "hierarchical": "1",
  "sequence_value": "1",
  "position": 1,
  "labeller_id": "clause_labeller",
  "anchor": null
}
```

When the element has no label the call is a tool error:

- `KALEIDL_UNKNOWN_ELEMENT: no element with id "nope" in the document`
  when no element carries that id;
- `KALEIDL_NO_LABEL: element "doc" has no label under this profile`
  when the element exists but the profile does not label it.

### `lint_document`

Lint a content tree without a profile: elements without an id
(`missing_element_id`), duplicate element ids (`duplicate_element_id`),
self targets (`self_target`) and dangling targets (`dangling_target`), in
depth-first pre-order — the same findings and order as
`kaleidl lint-document --format json` and `lintDocument`.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "method": "tools/call",
  "params": {
    "name": "lint_document",
    "arguments": { "document": { "root": { "type": "document", "id": "doc", "children": [{ "type": "clause", "id": "a", "target": "a" }] } } }
  }
}
```

Payload: `{ findings: [{ code, severity, element, message }] }`, with
`element` null for an element that has no id:

```json
{ "findings": [{ "code": "self_target", "severity": "error", "element": "a", "message": "Element 'a' targets itself." }] }
```

A document that is not valid JSON or has no element type is a tool
error (`KALEIDL_PARSE_ERROR`).

### `label_report`

Label a content tree error-tolerantly (`Engine#labelReport`): a
per-element rendering failure is recorded in `errors` and that element is
omitted from the labels and anchors while every element that rendered
keeps its label — the shape of `vectors/expected/label-report.json` and
`kaleidl label-report`.

```json
{
  "jsonrpc": "2.0",
  "id": 8,
  "method": "tools/call",
  "params": {
    "name": "label_report",
    "arguments": {
      "profile": "<lml text>",
      "document": { "root": { "type": "document", "id": "doc", "children": [] } }
    }
  }
}
```

Payload:

```json
{
  "labels": { "c1": { "assignment": "1", "reference": "Clause 1" } },
  "anchors": { "c1": "clause-1" },
  "errors": [
    { "element": "r_dangling", "code": "KALEIDL_RESOLUTION_ERROR", "message": "target reference names no labeled element: \"ghost\"" }
  ]
}
```

`labels` and `anchors` are keyed by element id in document order (the
anchors map omits elements without an anchor); `errors` is in
document/plan order, each `{ element, code, message }` with `element`
null for an element that has no id (or the single planning failure).
`format` and `labels` behave as for `label_document`. A report with
errors is a **successful** result — inspect `errors`; only a profile or
document failure is a tool error (`isError: true`).

### `list_conventions`

List the built-in convention profile library in catalogue order.

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "method": "tools/call",
  "params": { "name": "list_conventions", "arguments": {} }
}
```

Payload: `{ conventions: [{ id, title, description }] }` — the seven
conventions `ietf-rfc`, `ieee-sa`, `legal`, `patents`, `academic`,
`book` and `markdown-docs`.

### `get_convention`

Get one convention profile by id: its title, description and both profile
sources.

```json
{
  "jsonrpc": "2.0",
  "id": 10,
  "method": "tools/call",
  "params": { "name": "get_convention", "arguments": { "id": "ietf-rfc" } }
}
```

Payload: `{ id, title, description, lml, yaml }`. The `lml` source can
be passed straight back to the profile tools (or written to a file for
`kaleidl label`). An unknown id is a tool error:

```json
{ "content": [{ "type": "text", "text": "KALEIDL_UNKNOWN_CONVENTION: no convention with id \"nope\"" }], "isError": true }
```

### `list_flavors`

List the Metanorma flavor profile corpus in catalogue order.

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "method": "tools/call",
  "params": { "name": "list_flavors", "arguments": {} }
}
```

Payload: `{ flavors: [{ id, title, description }] }` — the 36 flavors
`bipm` through `wmo`, in stable id order.

### `get_flavor`

Get one Metanorma flavor profile by id.

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "method": "tools/call",
  "params": { "name": "get_flavor", "arguments": { "id": "iso" } }
}
```

Payload: `{ id, title, description, lml, yaml }`. An unknown id is a
tool error: `KALEIDL_UNKNOWN_FLAVOR: no flavor with id "nope"`.

For both catalogue lookups, a missing, empty or non-string `id`, or an
undeclared argument, is a JSON-RPC invalid params error (-32602).

## Resources

The server advertises `capabilities.resources: { listChanged: false }`
and exposes the static catalogues as MCP resources with
`mimeType: "application/json"` text contents. A catalogue resource's
`text` is the compact JSON payload of the matching tool, so a resource
read is the same data the tool returns (`structuredContent`). The
bundled MCP App view is served as a `text/html;profile=mcp-app`
resource:

| URI | Name | Payload |
| --- | --- | --- |
| `kaleidl://sequences` | `sequences` | `{ sequences: [{ name, type, preview }] }` — the `list_sequences` payload |
| `kaleidl://conventions` | `conventions` | `{ conventions: [{ id, title, description }] }` — the `list_conventions` payload |
| `kaleidl://flavors` | `flavors` | `{ flavors: [{ id, title, description }] }` — the `list_flavors` payload |
| `ui://kaleidl/label-manifest.html` | `label-manifest` | The bundled HTML page of the [MCP Apps](#mcp-apps) label view (`text/html;profile=mcp-app`, `_meta.ui` default-deny CSP) |

`resources/list` returns these four resources in this order;
`resources/templates/list` returns the per-id templates for the profile
sources:

| URI template | Name | Payload |
| --- | --- | --- |
| `kaleidl://conventions/{id}` | `convention-profile` | `{ id, title, description, lml, yaml }` — the `get_convention` payload |
| `kaleidl://flavors/{id}` | `flavor-profile` | `{ id, title, description, lml, yaml }` — the `get_flavor` payload |

`resources/read` takes `{ "uri": string }` and serves the four static
URIs plus every `kaleidl://conventions/<id>` and
`kaleidl://flavors/<id>` in the catalogues (the seven convention ids and
the 36 flavor ids). Its result is `{ contents: [{ uri, mimeType,
text, _meta? }] }` (legacy era; only the MCP App view item carries
`_meta.ui`), wrapped with `resultType` and `_meta` and
cached with `ttlMs` (`300000`) and `cacheScope: "public"` in the
2026-07-28 era:

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "method": "resources/read",
  "params": { "uri": "kaleidl://conventions/ietf-rfc" }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 11,
  "result": {
    "contents": [
      {
        "uri": "kaleidl://conventions/ietf-rfc",
        "mimeType": "application/json",
        "text": "{\"id\":\"ietf-rfc\",\"title\":\"IETF RFC\",\"description\":\"…\",\"lml\":\"…\",\"yaml\":\"…\"}"
      }
    ]
  }
}
```

`resources/list` and `resources/templates/list` carry `ttlMs` (`300000`)
and `cacheScope: "public"` in the 2026-07-28 era. An unknown resource
URI, an unknown profile id, a missing or non-string `uri` is a JSON-RPC
invalid params error `-32602`:

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "error": {
    "code": -32602,
    "message": "Resource not found",
    "data": { "uri": "kaleidl://conventions/nope" }
  }
}
```

## MCP Apps

The server implements the **MCP Apps** extension
([2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)):
a labeling tool points at a `ui://` resource in its `_meta.ui.resourceUri`,
and a host that supports the extension fetches that resource, renders it
in a sandboxed iframe, and pushes the tool result into the view over the
App postMessage protocol. Hosts that do not support MCP Apps ignore
`_meta.ui` and show the standard text and `structuredContent` result —
nothing changes for them.

### Extension negotiation

The server advertises the extension in its `capabilities.extensions`
map — the MCP 2026-07-28 extensions framework (SEP-1724,
`basic/versioning#extension-negotiation`):

```json
{
  "capabilities": {
    "tools": {},
    "resources": { "listChanged": false },
    "prompts": { "listChanged": false },
    "completions": {},
    "extensions": { "io.modelcontextprotocol/ui": {} }
  }
}
```

The same `extensions` entry is present in both eras: the legacy
`initialize` result (with `tools: { listChanged: false }` over the hosted
endpoint) and the 2026-07-28 `server/discover` result. The client
advertises its side in its own capabilities
(`io.modelcontextprotocol/ui: { mimeTypes: ["text/html;profile=mcp-app"] }`);
the server's `tools/list` is static and cacheable, so the `_meta.ui`
declarations are never gated on what the client advertises — a host
without MCP Apps ignores `_meta.ui`. Over the hosted endpoint a client
that does not advertise the extension gets the identical tool list,
resources and results.

### Tool declaration

Four tools declare the bundled view; their `title`, `description`,
`inputSchema`, `outputSchema`, result `structuredContent` and annotations
are unchanged:

| Tool | `_meta` |
| --- | --- |
| `label_document` | `{ "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }` |
| `explain_label` | `{ "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }` |
| `lint_document` | `{ "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }` |
| `label_report` | `{ "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }` |

Every other tool carries no `_meta`. Each `tools/list` entry is
unchanged apart from that field:

```json
{
  "name": "label_document",
  "title": "Label document",
  "description": "Label a content tree with a profile and return the labels keyed by element id (assignment and reference), the shape of `kaleidl label --format json`.",
  "inputSchema": { "type": "object", "…": "…" },
  "outputSchema": { "$schema": "https://json-schema.org/draft/2020-12/schema", "…": "…" },
  "annotations": { "readOnlyHint": true, "idempotentHint": true, "openWorldHint": false },
  "_meta": { "ui": { "resourceUri": "ui://kaleidl/label-manifest.html" } }
}
```

### UI resource

`ui://kaleidl/label-manifest.html` is listed by `resources/list` as the
`label-manifest` resource with `mimeType: "text/html;profile=mcp-app"`
and served by `resources/read`. Its `_meta.ui` declares a **default-deny
CSP** — the page inlines its script and styles and loads nothing from an
external origin:

```json
{
  "uri": "ui://kaleidl/label-manifest.html",
  "name": "label-manifest",
  "title": "Label manifest view",
  "mimeType": "text/html;profile=mcp-app",
  "_meta": {
    "ui": {
      "csp": {
        "connectDomains": [],
        "resourceDomains": [],
        "frameDomains": [],
        "baseUriDomains": []
      },
      "prefersBorder": true
    }
  }
}
```

The `resources/read` content item repeats the same `_meta.ui` (a content
item's `_meta.ui` takes precedence over the listing) and carries the
whole HTML document in `text`:

```json
{
  "contents": [
    {
      "uri": "ui://kaleidl/label-manifest.html",
      "mimeType": "text/html;profile=mcp-app",
      "text": "<!DOCTYPE html>…",
      "_meta": { "ui": { "csp": { "connectDomains": [], "…": "…" }, "prefersBorder": true } }
    }
  ]
}
```

In the 2026-07-28 era the read result is wrapped with `resultType:
"complete"`, `_meta["io.modelcontextprotocol/serverInfo"]`, `ttlMs`
(`300000`) and `cacheScope: "public"` like the other resources. Both
transports serve the same resource because stdio and `POST /mcp` share
`handleMessage`.

### The view

The view is built from `ui/label-app.html` and `ui/label-app.ts` by
`scripts/build-mcp-app.mjs` (esbuild) into the committed string module
`src/mcp-app-html.ts`; `npm run build` (and `prepack`) re-checks that the
module matches its source, and `npm run build:app` regenerates it. The
page uses the official `@modelcontextprotocol/ext-apps` `App` client
(pinned as a devDependency, `2.2.0`): it connects to the host with the
`ui/initialize` handshake, registers `ontoolresult` before connecting so
no pushed result is missed, and renders the result as a readable table —
every value is written as a DOM text node:

| Tool result | View |
| --- | --- |
| `label_document` | Labels table: element id, assignment, reference |
| `label_report` | Labels table with anchors, plus a rendering-errors table |
| `explain_label` | Manifest record: assignment, reference, hierarchical path, sequence value, position, labeller id, anchor |
| `lint_document` | Findings table: severity, code, element, message |
| `isError: true` | Error panel with the `CODE: message` text |

The HTML is a plain string constant in the server's source, so the MCP
handlers stay CJS- and edge-safe (the Worker bundle carries it too). Host
rendering is the host's responsibility; the server's side is
deterministic and self-contained. Host support varies by client — see
the [MCP Apps client
matrix](https://modelcontextprotocol.io/extensions/client-matrix).

## Prompts

The server advertises `capabilities.prompts: { listChanged: false }` and
ships three worked prompts. `prompts/list` returns them in this order,
each with its `name`, `title`, `description` and `arguments`:

| Prompt | Title | Arguments | Task |
| --- | --- | --- | --- |
| `label-document` | Label a document | `profile` (required), `document` (required) | Label a content tree with a profile; names `label_document`, `explain_label` and `label_report` |
| `validate-profile` | Validate a profile | `profile` (required) | Validate a profile and report its errors, instance count and findings; names `validate_profile`, `lint_profile` and `format_lml` |
| `choose-profile` | Choose a profile | `use_case` (required) | Pick the closest built-in profile for a described use case; names `list_conventions`, `list_flavors`, `get_convention`, `get_flavor` and `validate_profile` (and the `kaleidl://conventions` / `kaleidl://flavors` resources) |

`prompts/get` takes `{ "name": string, "arguments"?: { <arg>: string }
}` and returns `{ description, messages }`, where the single message is
`{ role: "user", content: { type: "text", text } }` with the rendered
prompt embedding the argument values:

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "method": "prompts/get",
  "params": {
    "name": "choose-profile",
    "arguments": { "use_case": "IETF RFC numbering" }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "result": {
    "description": "Pick the closest built-in convention or Metanorma flavor profile for a described use case.",
    "messages": [
      {
        "role": "user",
        "content": { "type": "text", "text": "Choose the closest built-in profile for this use case:\n\nIETF RFC numbering\n\n…" }
      }
    ]
  }
}
```

A `prompts/get` result carries `resultType: "complete"` and `_meta` in
the 2026-07-28 era (no caching hints); `prompts/list` adds `ttlMs`
(`300000`) and `cacheScope: "public"`. An unknown prompt name, an
undeclared argument, a non-string argument or a missing required
argument is a JSON-RPC invalid params error `-32602`. Prompts never
execute tools: they return the user message naming the task and the
tools to call.

## Completion

The server advertises `capabilities.completions: {}` (both eras) and
answers `completion/complete` with autocompletion suggestions for prompt
arguments and resource-template variables (MCP 2026-07-28, Server
Utilities — Completion). The request is:

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "method": "completion/complete",
  "params": {
    "ref": { "type": "ref/resource", "uri": "kaleidl://conventions/{id}" },
    "argument": { "name": "id", "value": "i" }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "result": {
    "completion": {
      "values": ["ietf-rfc", "ieee-sa"],
      "total": 2,
      "hasMore": false
    }
  }
}
```

`ref` is either a `ref/resource` `{ "type": "ref/resource", "uri":
<resource template> }` or a `ref/prompt` `{ "type": "ref/prompt",
"name": <prompt> }`; `argument` is `{ "name": string, "value": string }`,
the argument being completed and the prefix typed so far (an empty
string lists every suggestion). The optional `context` `{ "arguments"?:
{ <name>: string } }` carries already-resolved arguments; Kaleidl's
suggestion sets do not depend on it, so it is accepted and validated
(string values) without changing the result.

| Reference | Argument | Suggested values |
| --- | --- | --- |
| `ref/resource` `kaleidl://conventions/{id}` | `id` | The seven convention ids in catalogue order: `ietf-rfc`, `ieee-sa`, `legal`, `patents`, `academic`, `book`, `markdown-docs` |
| `ref/resource` `kaleidl://flavors/{id}` | `id` | The 36 Metanorma flavor ids in catalogue order: `bipm`, `bsh`, … `wmo` |
| `ref/prompt` `choose-profile` | `use_case` | The 43 built-in profile ids — the seven convention ids then the 36 flavor ids, in catalogue order |
| `ref/prompt` `label-document` | `profile`, `document` | None: free text (`values: []`) |
| `ref/prompt` `validate-profile` | `profile` | None: free text (`values: []`) |

Matching is a **case-insensitive prefix** match in candidate order
(`"IEEE"` suggests `ieee-sa`; `"wf"` matches no flavor id). `values`
carries at most 100 suggestions (MCP's completion response cap; the
current suggestion sets hold at most 43), `total` is the number of
matching values before the cap and `hasMore` is true when the cap cut
matches off. A free-text argument answers `{ "values": [],
"total": 0, "hasMore": false }`.

In the legacy era the result is exactly `{ "completion": { "values",
"total", "hasMore" } }`. In the 2026-07-28 era it carries
`resultType: "complete"` and `_meta["io.modelcontextprotocol/serverInfo"]`
and **no** caching hints — the `2026-07-28` completion spec does not
mark completion results cacheable:

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "result": {
    "resultType": "complete",
    "completion": { "values": ["iso"], "total": 1, "hasMore": false },
    "_meta": {
      "io.modelcontextprotocol/serverInfo": { "name": "kaleidl", "version": "0.1.34" }
    }
  }
}
```

An unknown prompt name, an unknown resource template (including a
static resource URI such as `kaleidl://conventions`), an unknown
argument name (a resource template's only variable is `id`), an
unknown `ref.type`, a missing or non-string `ref`/`argument` field or a
malformed request is a JSON-RPC invalid params error `-32602` (HTTP
`200` on legacy revisions, `400` on `2026-07-28`).
`completion/complete` needs the `Mcp-Method` header over Streamable
HTTP, no `Mcp-Name` header, and never runs a tool or reads a profile.

## Notes

- Profiles are source text; the server never reads the file system or
  the network. Clients read files and pass their contents.
- The server is stateless: every `tools/call` loads the profile it is
  given (the LML grammar runtime is parsed once per process).
- LML profiles spread over several files with `import` are not resolved
  from source text; use the CLI's file-based commands (`kaleidl label`,
  `kaleidl to-lml`) for them.
