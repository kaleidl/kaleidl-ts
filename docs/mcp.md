# MCP server (`kaleidl mcp`)

`kaleidl mcp` runs a Model Context Protocol (MCP) server over stdio so
agents and AI tools can validate, lint, label and explain MN 112 (LADL)
profiles and content trees, lint a content tree on its own, get an
error-tolerant label report, and browse the built-in convention and
Metanorma flavor profile catalogues. It ships in the `kaleidl` package
itself — no SDK, no extra dependencies, no network: everything runs
locally over the same engine and loaders as the CLI. The Cloudflare
Worker in `worker/` serves the same twelve tools over MCP Streamable
HTTP at `POST /mcp` ([Hosted MCP endpoint](#hosted-mcp-endpoint)).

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
twelve tools over MCP Streamable HTTP at `POST /mcp`.

> **Availability:** `https://api.kaleidl.org/mcp` is available **when
> the hosted API is deployed** — the Worker's `api.kaleidl.org` custom
> domain is owner-gated on DNS and is not live yet. Until then, run the
> Worker yourself with Wrangler (`cd worker && npx wrangler dev`, then
> `http://localhost:8787/mcp`) or deploy it to your own Cloudflare
> account (`cd worker && npx wrangler deploy` — see
> [`worker/README.md`](../worker/README.md)).

The endpoint is a **stateless** Streamable HTTP MCP server:

- **Transport**: MCP Streamable HTTP (JSON-RPC 2.0). Every JSON-RPC
  request or notification is its own `POST /mcp`. A request is answered
  with `Content-Type: application/json` (a single JSON-RPC response;
  no SSE stream is opened); a notification (`notifications/initialized`,
  or any message without an `id`) is answered `202 Accepted` with an
  empty body. The `Accept` header may list `application/json` and
  `text/event-stream`; the endpoint always answers JSON.
- **Protocol versions**: `2025-11-25`, `2025-06-18` and `2025-03-26` —
  the MCP revisions that define the Streamable HTTP transport.
  `initialize` echoes the requested revision when it is one of these,
  and answers `2025-11-25` (the newest) otherwise. The earlier
  `2024-11-05` revision uses the deprecated HTTP+SSE transport, and the
  `2026-07-28` revision replaces the initialize handshake with
  per-request `_meta`, `server/discover` and `resultType` — a different
  protocol model — so neither is served over this endpoint.
- **`MCP-Protocol-Version` header**: validated when present. An
  unsupported value (including `2024-11-05` and `2026-07-28`) answers
  `400 Bad Request` with the Worker's error envelope
  (`KALEIDL_INVALID_REQUEST`); an absent header is treated as
  `2025-03-26`, the spec's compatibility default.
- **No sessions, no server-initiated stream**: no `Mcp-Session-Id` is
  minted (a client-sent one is ignored), and `GET /mcp` and
  `DELETE /mcp` answer `405` with `Allow: POST`.
- **Same tools, same semantics as stdio**: `initialize`, `ping`,
  `tools/list` and `tools/call` handle the exact twelve tools of
  `kaleidl mcp` (`src/mcp-tools.ts` is shared by both servers). LML
  profiles are loaded in the Worker's wasm core (the same
  `compile_profile` parse behind `POST /label`); the shared handlers
  label the tree with the package's pure engine. JSON-RPC parse errors (`-32700`) and invalid
  requests (`-32600`) answer HTTP `400` with a JSON-RPC error body;
  method-not-found (`-32601`), invalid params (`-32602`) and internal
  errors (`-32603`) answer HTTP `200` with a JSON-RPC error response;
  tool failures are `isError: true` tool results, exactly as over stdio.
- **Same body cap and CORS as the REST routes**: 1 MiB request bodies
  (`413` `KALEIDL_PAYLOAD_TOO_LARGE`), permissive CORS headers on every
  response (`Access-Control-Allow-Headers: content-type,
  mcp-protocol-version`), and `OPTIONS` preflights answer `204`. The
  endpoint is public and credential-free, so every `Origin` is accepted
  (no origin is rejected with 403 — wildcard CORS is intentional).

A remote MCP client takes the endpoint URL directly. For a local
`npx wrangler dev` Worker, with Claude Code:

```sh
claude mcp add --transport http kaleidl http://localhost:8787/mcp
```

### curl

`initialize` answers the negotiated revision, the capabilities
(`{ tools: { listChanged: false } }`) and the server info:

```sh
curl -sS -X POST "${KALEIDL_MCP_URL:-https://api.kaleidl.org/mcp}" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-06-18' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
# {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"kaleidl","version":"..."},"instructions":"..."}}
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
# {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\"scope\":{\"assignment\":\"1\",\"reference\":\"Clause 1\"},...}"}]}}
```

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

- **Transport**: newline-delimited JSON-RPC 2.0 over stdio. One message
  per line; a message split across reads is reassembled; blank lines are
  ignored. JSON-RPC batch arrays are not supported (MCP does not use
  them) and are answered with invalid request (-32600).
- **Notifications** (messages without an `id`, including
  `notifications/initialized`) are never answered.
- **`initialize`**: echoes the client's `protocolVersion` when it is one
  the server speaks — `2025-06-18`, `2025-03-26` or `2024-11-05` — and
  answers `2025-06-18` otherwise. The result carries
  `capabilities: { tools: {} }`, `serverInfo: { name: "kaleidl",
  version }` (the package version) and a short `instructions` string.
- **`ping`** answers `{}`.
- **`tools/list`** returns the twelve tools below. Every tool declares
  a JSON Schema `inputSchema` (`additionalProperties: false`) and
  `annotations: { readOnlyHint: true }` — all tools are read-only and
  side-effect free.
- **`tools/call`** takes `{ "name": string, "arguments": object }`.

### Errors

Protocol failures are JSON-RPC error responses:

| Code | Meaning |
| --- | --- |
| `-32700` | Parse error — the line is not JSON (response `id` is `null`) |
| `-32600` | Invalid request — not a single JSON-RPC 2.0 request object |
| `-32601` | Method not found — an unknown method |
| `-32602` | Invalid params — an unknown tool, an undeclared argument, a missing required argument or a wrong argument type |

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

### Results

A successful tool result carries one text content item whose text is the
JSON value of the payload documented per tool below. For example
`tools/call` for `validate_profile` returns:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "{\"valid\":true,\"instances\":5,\"errors\":[]}" }]
  }
}
```

`validate_profile` reports an invalid profile as a **successful** result
with `"valid": false` — never as `isError` — so a client can inspect the
errors programmatically.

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

## Notes

- Profiles are source text; the server never reads the file system or
  the network. Clients read files and pass their contents.
- The server is stateless: every `tools/call` loads the profile it is
  given (the LML grammar runtime is parsed once per process).
- LML profiles spread over several files with `import` are not resolved
  from source text; use the CLI's file-based commands (`kaleidl label`,
  `kaleidl to-lml`) for them.
