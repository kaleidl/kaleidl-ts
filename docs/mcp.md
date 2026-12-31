# MCP server (`kaleidl mcp`)

`kaleidl mcp` runs a Model Context Protocol (MCP) server over stdio so
agents and AI tools can validate, lint, label and explain MN 112 (LADL)
profiles and content trees. It ships in the `kaleidl` package itself —
no SDK, no extra dependencies, no network: everything runs locally over
the same engine and loaders as the CLI.

## Running

```sh
npx -y kaleidl mcp
```

Or, with the package installed, `kaleidl mcp`. The process reads
newline-delimited JSON-RPC 2.0 messages from stdin and writes responses
to stdout until stdin closes, then exits 0. stdout carries protocol
messages only; a client may write logs and errors to stderr.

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
- **`tools/list`** returns the six tools below. Every tool declares a
  JSON Schema `inputSchema` (`additionalProperties: false`) and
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
document that does not label, an element with no label — is **not** a
protocol error. Per MCP it is a successful `tools/call` result with
`isError: true` and a single text content item `CODE: message`:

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
plus two tool codes from `explain_label`: `KALEIDL_UNKNOWN_ELEMENT` (no
element with that id is in the document) and `KALEIDL_NO_LABEL` (the
element is in the document but the profile does not label it).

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
- `document` (object or JSON string, required by the labeling tools) —
  the content tree in the testsuite vectors' shape: a `{ "root": … }`
  object or the bare element carrying `id`, `type`, `context`,
  `definition`, `number`, `target` and `children`.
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

`label_document` does not include an `anchors` field yet — the anchors
API is not part of the TypeScript engine on this release; the field
will be added alongside it without changing the label shape.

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

## Notes

- Profiles are source text; the server never reads the file system or
  the network. Clients read files and pass their contents.
- The server is stateless: every `tools/call` loads the profile it is
  given (the LML grammar runtime is parsed once per process).
- LML profiles spread over several files with `import` are not resolved
  from source text; use the CLI's file-based commands (`kaleidl label`,
  `kaleidl to-lml`) for them.
