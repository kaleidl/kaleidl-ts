# kaleidl hosted API (`worker/`)

A stateless Cloudflare Worker around the kaleidl wasm core
(kaleidl/kaleidl-ts#127), serving `https://api.kaleidl.org`. Profile
loading and labeling run in the wasm core (the kaleidl-rs conformance
core, built to `wasm/`); lint, validation and SARIF run in kaleidl's
plain-JavaScript modules (`src/lint.ts`, `src/sarif.ts`). Deployment to
`api.kaleidl.org` is a separate DNS/wrangler step (see [Deploy](#deploy)).
No secrets are needed.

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
| `GET /openapi.json` | — | the OpenAPI 3.1 description (`worker/openapi.json`) |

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

### Errors, CORS, size cap

Every response — errors and preflights included — carries:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Headers: content-type
Access-Control-Allow-Methods: GET, POST, OPTIONS
```

`OPTIONS` preflights answer `204` with no body. Request bodies are
capped at 1 MiB (`1048576` bytes).

Failures use the uniform JSON envelope:

```json
{ "error": { "code": "KALEIDL_*", "message": "..." } }
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `KALEIDL_INVALID_REQUEST` | body not JSON / not an object, missing or invalid field, bad `format` |
| 400 | `KALEIDL_PARSE_ERROR` | profile or document failed to parse (incl. a `format` mismatch) |
| 400 | `KALEIDL_RESOLUTION_ERROR` | profile references an undefined instance or sequence |
| 400 | `KALEIDL_SEQUENCE_EXHAUSTED` | a sequence cannot produce the requested position |
| 400 | `KALEIDL_ERROR` | another failure raised on the profile/document |
| 413 | `KALEIDL_PAYLOAD_TOO_LARGE` | body over 1 MiB |
| 404 | `KALEIDL_NOT_FOUND` | unknown route, or unknown convention/flavor id |
| 405 | `KALEIDL_METHOD_NOT_ALLOWED` | known route, wrong method (`Allow` header names the methods) |
| 500 | `KALEIDL_ERROR` | unexpected failure |

`POST /validate` reports an invalid profile as `200` with
`{ "valid": false, "error": { "code", "message" } }`; its error
envelope (400) is for a malformed request only.

## Layout

```
worker/
  wrangler.toml       Worker config: name kaleidl-api, CompiledWasm rule,
                      browser-build aliases, api.kaleidl.org route, observability
  openapi.json        OpenAPI 3.1 description served at /openapi.json
  src/index.ts        Worker entry: export default { fetch } and named fetch(request, env)
  src/app.ts          Router, CORS, 1 MiB cap, validation, error envelope
  src/runtime.ts      label/document-lint/label-report/compile/lint/validate/sarif over the wasm core + src/ modules
  src/wasm.ts         wasm-bindgen glue -> WasmCore adapter
  src/errors.ts       Wire codes and error classification (core strings -> KALEIDL_*)
  src/precono.ts      Edge entry for the Precono SDK (keeps its embedded schema)
  test/api.test.ts    Route, envelope, OpenAPI and bundled-entry tests (plain Node)
  test.sh             `bash worker/test.sh` from the repo root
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

```sh
cd worker
npx wrangler deploy       # after the wasm/ build above
```

`wrangler.toml` declares `api.kaleidl.org` as a **custom domain**
(`routes = [{ pattern = "api.kaleidl.org", custom_domain = true }]`):
Wrangler creates the DNS record and certificate, so the `kaleidl.org`
zone must be in the Cloudflare account. The alternative, when the DNS
record is managed separately, is a proxied `api.kaleidl.org` record plus
a zone route:

```toml
routes = [{ pattern = "api.kaleidl.org/*", zone_name = "kaleidl.org" }]
```

`[observability] enabled = true` turns on Workers Logs/traces. No
secrets or bindings are configured.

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
endpoint).

The wasm-backed tests find the core package at `$KALEIDL_WASM_PKG`,
else the repo's `wasm/`, else the sibling `kaleidl-rs/wasm/pkg`; with
none present they skip and the routing, OpenAPI and error-envelope
tests still run.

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
```
