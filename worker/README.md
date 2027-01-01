# kaleidl hosted API (`worker/`)

A stateless Cloudflare Worker around the kaleidl wasm core
(kaleidl/kaleidl-ts#127), serving `https://api.kaleidl.org`. Profile
loading and labeling run in the wasm core (the kaleidl-rs conformance
core, built to `wasm/`); lint, validation and SARIF run in kaleidl's
plain-JavaScript modules (`src/lint.ts`, `src/sarif.ts`). It also serves
the hosted MCP endpoint at `POST /mcp` (MCP Streamable HTTP, stateless
JSON-RPC 2.0, sharing the twelve-tool registry, resource catalogue and
worked prompts of `kaleidl mcp`; kaleidl/kaleidl-ts#154, #162) and its
SEP-2127 MCP Server Card at `GET /mcp/server-card`
(kaleidl/kaleidl-ts#177). Deployment to
`api.kaleidl.org` is the owner-gated step in [Deploy](#deploy) (the
`deploy-worker.yml` Actions workflow or a local `npx wrangler deploy`) —
`api.kaleidl.org` is not live until that step. The Worker itself needs no
secrets or bindings.

## Routes

| Route | Request | Response |
| --- | --- | --- |
| `GET /health` | — | `{ "status": "ok", "version": "<package version>" }` |
| `POST /label` | `{ "profile", "format"?, "files"?, "document", "labels"? }` | `{ "labels": { id: { "assignment", "reference", "hierarchical" } }, "manifest": { id: { ... } } }` |
| `POST /lint` | `{ "profile", "format"?, "files"? }` | `{ "findings": [ { "code", "severity", "instance", "message" } ] }` |
| `POST /lint-document` | `{ "document" }` | `{ "findings": [ { "code", "severity", "element", "message" } ] }` |
| `POST /label-report` | `{ "profile", "format"?, "files"?, "document", "labels"? }` | `{ "labels": { id: { "assignment", "reference" } }, "anchors": { id: anchor }, "errors": [ { "element", "code", "message" } ] }` |
| `POST /compile` | `{ "profile", "format"?, "files"? }` | the `kaleidl-profile-compiled/1` envelope (`application/json`) |
| `POST /validate` | `{ "profile", "format"?, "files"? }` | `{ "valid": true, "instances": n }` or `{ "valid": false, "error": { "code", "message" } }` |
| `POST /sarif` | `{ "profile", "format"?, "files"? }` | SARIF 2.1.0 log, `Content-Type: application/sarif+json` |
| `GET /conventions` | — | `{ "conventions": [ { "id", "title", "description" } ] }` |
| `GET /conventions/<id>` | — | `{ "id", "title", "description", "lml", "yaml" }` (404 `KALEIDL_NOT_FOUND` for an unknown id) |
| `GET /flavors` | — | `{ "flavors": [ { "id", "title", "description" } ] }` |
| `GET /flavors/<id>` | — | `{ "id", "title", "description", "lml", "yaml" }` (404 `KALEIDL_NOT_FOUND` for an unknown id) |
| `POST /mcp` | a JSON-RPC 2.0 request or notification (MCP Streamable HTTP) | a JSON-RPC 2.0 response (`application/json`), or `202` with no body for a notification |
| `GET /mcp/server-card` | — (optional `If-None-Match`) | the SEP-2127 MCP Server Card, `application/mcp-server-card+json` (or `304` with no body when `If-None-Match` matches the `ETag`) |
| `GET /openapi.json` | — | the OpenAPI 3.2 description (`worker/openapi.json`) |

- `profile` is the profile source: its LML or YAML realization, or a
  `kaleidl-profile-compiled/1` compiled profile envelope. `format`
  (`"lml"` or `"yaml"`) is optional; omitted, the format is detected
  from the source (a top-level `schema:` line is the YAML realization).
  A source in the other format is a parse error; a compiled envelope
  takes no `format`.
- `files` is an optional JSON object mapping relative LML module paths
  to source text (e.g. `{ "base.lml": "…" }`). When present, the profile
  is an LML entry source compiled with the core's
  `compile_profile_with_imports` (base path `"."`), so `import "path"`
  directives resolve against the given modules; `format: "yaml"` with
  `files` is a 400 `KALEIDL_INVALID_REQUEST`. `/lint` and `/sarif`
  hydrate the compiled envelope with `loadProfileCompiled` for the pure
  lint.
- `document` is `{ "root": element }` or the bare element — the
  content tree the CLI's `label` command takes.
- `labels` is an optional host label catalog (vocabulary key → Fluent
  pattern), as the CLI's `--catalog`.
- `labels` in the `/label` response is the CLI's `label --format json`
  shape (`{ id: { assignment, reference } }`) plus `hierarchical`;
  `manifest` is the CLI's `label --format manifest` records.
- `/lint-document` is the profile-free document lint (core
  `lint_document_json`): missing and duplicate element ids, self targets
  and dangling targets in depth-first pre-order and the core's fixed
  per-element rule order.
- `/label-report` is error-tolerant labeling (core `label_report_json`):
  the labels and anchors of the elements that rendered plus the
  per-element failures in `errors` (document/plan order) — the
  conformance `label-report.json` shape. Per-element labeling errors
  stay in the 200 report; a malformed profile or document is an error
  response.
- `/compile` returns the compiled-profile envelope the core writes
  (`compile_profile`, or `compile_profile_with_imports` with `files`);
  passing it as `profile` labels, lints and validates like the source.
- `/conventions` and `/flavors` serve the built-in profile catalogues
  (`conventions()` / `convention(id)` and `flavors()` / `flavor(id)`):
  the list routes carry each entry's `id`, `title` and `description`,
  the single-entry routes add both realizations (`lml` and `yaml`).

### MCP endpoint (`POST /mcp`)

`POST /mcp` is the hosted Model Context Protocol endpoint
(kaleidl/kaleidl-ts#154): stateless Streamable HTTP, JSON-RPC 2.0, over
the exact same twelve read-only tools, resource catalogue and prompt
library as the stdio server (`kaleidl mcp`, `src/mcp-tools.ts`). See
[`docs/mcp.md`](../docs/mcp.md) for the tools, resources, prompts and
their arguments.

- **Requests**: legacy era (`initialize`, `ping`, `tools/list`,
  `tools/call`, `resources/list`, `resources/read`,
  `resources/templates/list`, `prompts/list`, `prompts/get`) —
  `initialize` negotiates a protocol revision and returns
  `protocolVersion`, `capabilities: { tools: { listChanged: false },
  resources: { listChanged: false }, prompts: { listChanged: false },
  completions: {}, extensions: { "io.modelcontextprotocol/ui": {} } }`,
  `serverInfo: { name: "kaleidl", version }` and `instructions`; `ping`
  answers `{}`; `tools/list` returns the twelve `MCP_TOOLS` definitions
  (each with `title`, `inputSchema`, a JSON Schema 2020-12
  `outputSchema` and annotations); `tools/call` returns the tool result
  — a success carries `structuredContent` (matching the tool's
  `outputSchema`) alongside the text content item, a tool failure is
  `isError: true` with a `CODE: message` text item and no
  `structuredContent`; `resources/list`, `resources/templates/list`
  and `resources/read` serve the static catalogues
  (`kaleidl://sequences`, `kaleidl://conventions`, `kaleidl://flavors`
  and the `{id}` profile sources); `prompts/list` and `prompts/get`
  serve the three worked prompts (`label-document`,
  `validate-profile`, `choose-profile`). Modern `2026-07-28` era
  (`server/discover` plus the same methods) — each request
  carries per-request `_meta` and answers results with
  `resultType: "complete"` and `_meta["io.modelcontextprotocol/serverInfo"]`;
  `server/discover`, `tools/list`, `resources/list`,
  `resources/templates/list`, `resources/read` and `prompts/list` add
  `ttlMs` and `cacheScope`.
- **Notifications**: `notifications/initialized` — and any message
  without an `id` — is accepted with `202 Accepted` and an empty body.
- **Protocol versions**: dual-era. Legacy `2025-11-25`, `2025-06-18` and
  `2025-03-26` (the Streamable HTTP revisions): `initialize` echoes a
  supported requested revision and answers `2025-11-25` for an unknown
  one. Modern `2026-07-28`: per-request `_meta`
  (`io.modelcontextprotocol/protocolVersion` + `clientCapabilities`),
  `server/discover`, `resultType` and caching hints. `2024-11-05`'s
  HTTP+SSE transport is not served.
- **Modern headers**: `MCP-Protocol-Version` (required, matching
  `_meta`), `Mcp-Method` (matching the body `method`) and `Mcp-Name`
  (for `tools/call`, `resources/read`, `prompts/get`, matching
  `params.name` / `params.uri`, Base64 sentinel decoded). Missing or
  mismatched → `400` JSON-RPC `HeaderMismatch` (`-32020`); unsupported
  version → `400` `UnsupportedProtocolVersion` (`-32022`); missing
  required `_meta` field → `400` `-32602`; invalid params (including an
  unknown resource or prompt) → `400` `-32602`; unknown method → `404`
  `-32601`.
- **Legacy `MCP-Protocol-Version` header**: validated when present; an
  unsupported value is a `400` `KALEIDL_INVALID_REQUEST` envelope.
  Absent, the request is treated as `2025-03-26` (the spec default).
  An `MCP-Session-Id` and `Last-Event-ID` sent by a client are ignored:
  no session is minted and streams are not resumable.
- **Responses**: `Content-Type: application/json` (no SSE stream).
  JSON-RPC parse errors (`-32700`) and invalid requests (`-32600`)
  answer HTTP `400` with a JSON-RPC error body; method-not-found
  (`-32601`), invalid params (`-32602`) and internal errors (`-32603`)
  answer HTTP `200` with a JSON-RPC error response.
- **Methods**: `GET /mcp` and `DELETE /mcp` answer `405` with
  `Allow: POST` (no server-initiated stream, no protocol-level session);
  `OPTIONS` answers the CORS preflight with `204`.
- **MCP Apps extension**: both eras advertise the extension in
  `capabilities.extensions`: `{ "io.modelcontextprotocol/ui": {} }`
  (2026-07-28 extensions framework). The tool `_meta.ui.resourceUri`
  metadata is static and never gated on the client's capabilities.
- **Execution**: LML profiles are loaded in the wasm core
  (`WorkerRuntime#profile` — `compile_profile` + `loadProfileCompiled`,
  the same parse `POST /label` runs); the shared tool handlers run over
  the hydrated profile. Request bodies are capped at 1 MiB like every
  other route.

### Server Card (`GET /mcp/server-card`)

The MCP Server Card (SEP-2127, Extensions Track) lives at the reserved
`<streamable-http-url>/server-card` location for
`https://api.kaleidl.org/mcp` (kaleidl/kaleidl-ts#177):

- **Response**: `Content-Type: application/mcp-server-card+json`, the
  card conforming to
  `https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json`:
  `$schema`, `name` (`io.github.kaleidl/kaleidl`, the MCP Registry
  name), `version` (`options.version`, the package version), `title`,
  `description`, `websiteUrl`, `icons` (`[{ src, sizes, mimeType }]`,
  the same list `server.json` declares), `repository` (`{ url,
  source: "github", id }`) and one `remotes` entry —
  `{ "type": "streamable-http", "url": "https://api.kaleidl.org/mcp",
  "supportedProtocolVersions": ["2026-07-28", "2025-11-25",
  "2025-06-18", "2025-03-26"] }`. The card never enumerates tools,
  resources or prompts.
- **Consistency**: `version` is the `/health` and `serverInfo.version`
  value, `title` / `description` / `websiteUrl` / `icons` / `repository`
  are `server.json`'s, and the remote's `supportedProtocolVersions` is the
  exact `server/discover` `supportedVersions` list (modern first, then
  the legacy Streamable HTTP revisions).
- **Headers**: the SEP-2127 CORS block (`Access-Control-Allow-Origin:
  *`, `Access-Control-Allow-Methods: GET`, `Access-Control-Allow-Headers:
  Content-Type, If-None-Match`, `Access-Control-Expose-Headers: ETag`),
  `Cache-Control: public, max-age=3600`, and a strong `ETag` (the quoted
  lowercase hex SHA-256 of the exact body bytes).
- **Conditional GET**: an `If-None-Match` matching the ETag (weak
  comparison: `W/` form, an entity-tag list, or `*`) answers `304 Not
  Modified` with no body, still carrying the CORS, cache and ETag
  headers.
- **Methods**: `GET` only; `POST`, `DELETE` and other methods answer
  `405` with `Allow: GET`; `OPTIONS` answers the CORS preflight (`204`).
  The route needs no wasm core.

### Errors, CORS, size cap

Every response — errors and preflights included — carries:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: content-type, mcp-protocol-version, mcp-method, mcp-name, if-none-match
Access-Control-Allow-Methods: GET, POST, OPTIONS
```

(`GET /mcp/server-card` answers with the SEP-2127 Server Card CORS block
described above, which adds `Access-Control-Expose-Headers: ETag`.)

`OPTIONS` preflights answer `204` with no body. Request bodies are
capped at 1 MiB (`1048576` bytes).

Failures use the uniform JSON envelope:

```json
{ "error": { "code": "KALEIDL_*", "message": "..." } }
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `KALEIDL_INVALID_REQUEST` | body not JSON / not an object, missing or invalid field, bad `format`, unsupported `MCP-Protocol-Version` |
| 400 | `KALEIDL_PARSE_ERROR` | profile or document failed to parse (incl. a `format` mismatch) |
| 400 | `KALEIDL_RESOLUTION_ERROR` | profile references an undefined instance or sequence |
| 400 | `KALEIDL_SEQUENCE_EXHAUSTED` | a sequence cannot produce the requested position |
| 400 | `KALEIDL_ERROR` | another failure raised on the profile/document |
| 413 | `KALEIDL_PAYLOAD_TOO_LARGE` | body over 1 MiB |
| 404 | `KALEIDL_NOT_FOUND` | unknown route, or unknown convention/flavor id |
| 405 | `KALEIDL_METHOD_NOT_ALLOWED` | known route, wrong method (`Allow` header names the methods) |
| 500 | `KALEIDL_ERROR` | unexpected failure |

`POST /mcp` answers its legacy JSON-RPC protocol errors in JSON-RPC
error responses (`-32700` / `-32600` with HTTP 400; `-32601` / `-32602` /
`-32603` with HTTP 200), and its `2026-07-28` errors with HTTP 400
(`-32020` HeaderMismatch, `-32022` UnsupportedProtocolVersion, `-32602`
missing required `_meta` field, `-32600`/`-32700`) or HTTP 404 (`-32601`
unknown method), rather than the envelope; its request-level failures
(unsupported legacy `MCP-Protocol-Version`, body over 1 MiB) use the
envelope above.

`POST /validate` reports an invalid profile as `200` with
`{ "valid": false, "error": { "code", "message" } }`; its error
envelope (400) is for a malformed request only.

## Layout

```
worker/
  wrangler.toml       Worker config: name kaleidl-api, CompiledWasm rule,
                      browser-build aliases, api.kaleidl.org route, observability
  openapi.json        OpenAPI 3.2 description served at /openapi.json
  src/index.ts        Worker entry: export default { fetch } and named fetch(request, env)
  src/app.ts          Router, ROUTES table, validation, error envelope
  src/http.ts         CORS headers, 1 MiB body cap, JSON response helpers, error envelope
  src/mcp.ts          POST /mcp: MCP Streamable HTTP over the shared src/mcp-tools.ts registry
  src/server-card.ts  GET /mcp/server-card: the SEP-2127 MCP Server Card, ETag and If-None-Match
  src/runtime.ts      label/document-lint/label-report/compile/lint/validate/sarif/profile over the wasm core + src/ modules
  src/wasm.ts         wasm-bindgen glue -> WasmCore adapter
  src/errors.ts       Wire codes and error classification (core strings -> KALEIDL_*)
  src/precono.ts      Edge entry for the Precono SDK (keeps its embedded schema)
  test/api.test.ts    Route, envelope, OpenAPI and bundled-entry tests (plain Node)
  test.sh             `bash worker/test.sh` from the repo root
  verify-live.sh      Post-deploy live checks (`sh worker/verify-live.sh [--base URL]`)
```

## Local development

The Worker imports the wasm core from the repository's `wasm/` directory
(gitignored; built from kaleidl-rs at the pinned `WASM_CORE_REF`). Build
it first, then run Wrangler:

```sh
# from the repo root — the same steps CI's wasm-core job / release.yml run
cargo build --manifest-path ../kaleidl-rs/wasm/Cargo.toml --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir wasm \
  ../kaleidl-rs/wasm/target/wasm32-unknown-unknown/release/kaleidl_wasm.wasm

cd worker
npx wrangler dev          # http://localhost:8787
```

(Run `npm ci` in the repo root first: the Worker imports `../src/*` and
the root `node_modules`.)

The Worker's `wrangler.toml` aliases `rhoella` and `precono` to their
browser/edge builds so the bundle carries no Node built-ins:

- `rhoella` → `node_modules/rhoella/dist/browser/rhoella.js`
- `precono` → `worker/src/precono.ts` (re-exports `precono/browser` and
  keeps the SDK's embedded schema in the bundle — `precono/browser`'s
  bare side-effect import is dropped by bundlers under the package's
  `"sideEffects": false`).

The wasm binary is imported through Wrangler's `CompiledWasm` rule
(`import wasmModule from "../../wasm/kaleidl_wasm_bg.wasm"`), so the
Worker receives a `WebAssembly.Module` and never fetches a URL.

## Deploy

Deployment to `api.kaleidl.org` is owner-gated (kaleidl/kaleidl-ts#164):
the workflow below never creates DNS records or secrets.

### GitHub Actions (one-click)

`.github/workflows/deploy-worker.yml` (`workflow_dispatch`, permissions
`contents: read`; kaleidl/kaleidl-ts#172) deploys the Worker from
GitHub Actions:

1. fails fast with a clear error when the repository secrets
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are missing;
2. checks out kaleidl-rs at the pinned `WASM_CORE_REF` (the same pin,
   build profile, lock-derived `wasm-bindgen-cli`, pinned binaryen
   `version_134.a` checksum and `wasm-opt -Oz` step as `ci.yml` and
   `release.yml`) and generates the wasm package into `wasm/`;
3. runs `npm ci` and `bash worker/test.sh` against that wasm core;
4. deploys `worker/` with Wrangler (`npx wrangler deploy` from `worker/`,
   pinned `WRANGLER_VERSION`);
5. verifies the live deployment with `sh worker/verify-live.sh`.

The repository secrets (owner adds them under Settings → Secrets and
variables → Actions):

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | a Cloudflare API token with the *Workers Scripts: Edit* permission on the account |
| `CLOUDFLARE_ACCOUNT_ID` | the Cloudflare account id that holds the `kaleidl.org` zone |

DNS prerequisite: `wrangler.toml` declares `api.kaleidl.org` as a **custom
domain** (`routes = [{ pattern = "api.kaleidl.org", custom_domain = true }]`):
Wrangler creates the DNS record and certificate, so the `kaleidl.org`
zone must be in the Cloudflare account. The alternative, when the DNS
record is managed separately (a proxied `api.kaleidl.org` record plus a
zone route):

```toml
routes = [{ pattern = "api.kaleidl.org/*", zone_name = "kaleidl.org" }]
```

### Local deploy

```sh
cd worker
npx wrangler deploy       # after the wasm/ build above
```

### Verify a deployment

`worker/verify-live.sh` (POSIX shell, `curl` + `node` for JSON) checks a
deployed Worker end to end:

```sh
sh worker/verify-live.sh                                # https://api.kaleidl.org
sh worker/verify-live.sh --base http://localhost:8787   # local `npx wrangler dev`
```

It verifies `GET /health` (`status: ok`, version = `package.json`),
`GET /openapi.json` (OpenAPI 3.2 with the Worker routes),
`GET /mcp/server-card` (the SEP-2127 card: media type, name, version,
CORS/cache/ETag headers), `GET
/conventions` (7) and `GET /flavors` (36), a `POST /label` round-trip
under a small ISO-style clause profile, `POST /lint-document` (the
dangling target is reported), `POST /label-report`, and `POST /mcp`
(`server/discover` in the `2026-07-28` era, then `tools/call
label_document`). Every check prints `ok` or `FAIL` with a one-line
reason; the script exits non-zero with the failure report when any check
fails, and aborts after `/health` when the base URL is unreachable.
`test/agent-distribution.test.ts` pins the workflow and runs the script
against a local stub of the API.

`[observability] enabled = true` turns on Workers Logs/traces. No
secrets or bindings are configured on the Worker.

## Tests

From the repo root:

```sh
bash worker/test.sh
```

Plain Node (22+) — no network and no wrangler. The tests call the
`fetch` handler with `Request` objects for every route: success paths
against the testsuite vectors (including the document-lint and
label-report vectors and the in-memory LML module vectors through
`files`), profile/document failures, malformed requests, `OPTIONS`,
404/405 (including unknown catalogue ids), the 1 MiB cap (declared and
streamed bodies), OpenAPI paths/refs matching the router, the
`WebAssembly.Module` initialization path, and an esbuild bundle of the
Worker entry (no `node:` imports; the bundled `fetch` answers every
endpoint). The Server Card is covered end to end too: the 200 with its
media type, CORS block, `Cache-Control` and strong `ETag`; the
`If-None-Match` → `304` with no body; `405` on other methods; and its
agreement with `/health`, `server.json` and `POST /mcp` `server/discover`
(`serverInfo`, `supportedVersions`, `capabilities.extensions`).

The wasm-backed tests find the core package at `$KALEIDL_WASM_PKG`,
else the repo's `wasm/`, else the sibling `kaleidl-rs/wasm/pkg`; with
none present they skip and the routing, OpenAPI and error-envelope
tests still run. Also covered: the MCP endpoint (`POST /mcp` — the
`initialize` negotiation, `notifications/initialized` → `202`, `ping`,
`tools/list` matching `MCP_TOOLS`, the MCP Apps extension capability in
both eras, `tools/call` structured output (`structuredContent`)
validated against each tool's `outputSchema` in both eras,
`resources/list`, `resources/templates/list`, `resources/read`,
`prompts/list` and `prompts/get`, `tools/call label_document` over the
wasm core, `isError: true` tool errors, the `-32700`/`-32600`/`-32601`/
`-32602` protocol errors, `MCP-Protocol-Version` validation, `GET`/
`DELETE` `405` and CORS), and a bundled-Worker `POST /mcp` call.

`test/agent-distribution.test.ts` (part of `npm test`) checks the deploy
workflow `.github/workflows/deploy-worker.yml` (its `WASM_CORE_REF`
equals `ci.yml`'s and `release.yml`'s, both Cloudflare secrets are
referenced, `worker/verify-live.sh` runs) and runs
`worker/verify-live.sh` against a local stub of the API — a healthy run
passes every check and a wrong `/health` version or an unreachable base
exits non-zero with the failure report.

## curl examples

```sh
curl https://api.kaleidl.org/health
# {"status":"ok","version":"0.1.28"}

# POST /label: profile + document from the testsuite vectors
jq -n --rawfile profile vectors/profiles/iso_iec_label_style.lml \
      --slurpfile document vectors/documents/golden-tree.json \
      '{profile: $profile, document: $document[0]}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/label

jq -n --rawfile profile vectors/profiles/iso_iec_label_style.yaml \
      '{profile: $profile, format: "yaml"}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/lint
# {"findings":[]}

jq -n --rawfile profile vectors/profiles/iso_iec_label_style.yaml \
      '{profile: $profile}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/validate
# {"valid":true,"instances":92}

jq -n --rawfile profile vectors/profiles/iso_iec_label_style.yaml \
      '{profile: $profile}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/sarif
# {"$schema":"https://json.schemastore.org/sarif-2.1.0.json","version":"2.1.0","runs":[...]}

# POST /lint-document: a content tree, no profile
jq -n --slurpfile document vectors/documents/document-lint-tree.json \
      '{document: $document[0]}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/lint-document
# {"findings":[{"code":"dangling_target",...}]}

# POST /label-report: error-tolerant labeling
jq -n --rawfile profile vectors/profiles/anchors_label_style.yaml \
      --slurpfile document vectors/documents/label-report-tree.json \
      '{profile: $profile, document: $document[0]}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/label-report
# {"labels":{...},"anchors":{...},"errors":[...]}

# POST /compile with in-memory LML modules
jq -n --rawfile profile vectors/profiles/modules/child.lml \
      --rawfile base vectors/profiles/modules/base.lml \
      '{profile: $profile, files: {"base.lml": $base}}' |
  curl -sS -X POST -H 'content-type: application/json' \
    --data-binary @- https://api.kaleidl.org/compile
# {"schema":"kaleidl-profile-compiled/1","instances":[...]}

curl https://api.kaleidl.org/conventions
curl https://api.kaleidl.org/conventions/ietf-rfc
curl https://api.kaleidl.org/flavors
curl https://api.kaleidl.org/flavors/iso
curl https://api.kaleidl.org/openapi.json

# GET /mcp/server-card: the SEP-2127 MCP Server Card
curl -sS https://api.kaleidl.org/mcp/server-card
# {"$schema":"https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json","name":"io.github.kaleidl/kaleidl","version":"...","title":"Kaleidl",...,"remotes":[{"type":"streamable-http","url":"https://api.kaleidl.org/mcp","supportedProtocolVersions":["2026-07-28","2025-11-25","2025-06-18","2025-03-26"]}]}

# Conditional GET: the ETag from the previous response answers 304 with no body
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "If-None-Match: $(curl -sSI https://api.kaleidl.org/mcp/server-card | tr -d '\r' | sed -n 's/^[Ee][Tt][Aa][Gg]:[[:space:]]*//p')" \
  https://api.kaleidl.org/mcp/server-card
# 304

# POST /mcp: MCP Streamable HTTP — initialize, then tools/call
curl -sS -X POST https://api.kaleidl.org/mcp \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
# {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{"listChanged":false}},"serverInfo":{"name":"kaleidl","version":"..."},...}}

jq -n --rawfile profile vectors/profiles/iso_iec_label_style.lml \
      --slurpfile document vectors/documents/golden-tree.json \
  '{jsonrpc: "2.0", id: 2, method: "tools/call",
    params: {name: "label_document",
             arguments: {profile: $profile, document: $document[0]}}}' |
  curl -sS -X POST https://api.kaleidl.org/mcp \
    -H 'content-type: application/json' \
    --data-binary @-
# {"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"{...}"}]}}
```
