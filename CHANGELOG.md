## [0.1.37] - 2027-01-02

### Fixed

- `loadLml` syntax errors (kaleidl/kaleidl-ts#191): parsanol reports an
  LML grammar syntax failure as a thrown string; `src/node-loaders.ts`
  now wraps it in the typed `ParseError` with the parser's message
  preserved, so every loader rejects with the `KaleidlError` family.

### Changed

- Dependency floors refreshed (kaleidl/kaleidl-ts#195): `js-yaml`
  `^5.7.0` (was `^5.6.2`), `parsanol` `^1.8.450` (was `^1.8.430`),
  `precono` `^0.1.6` (was `^0.1.1`), `rhoella-cldr` `^0.2.58` (was
  `^0.2.57`). `rhoella` stays `^0.3.61`: rhoella 0.3.78+ prints its loud
  native-fallback warning to stderr until its platform packages are
  published on npm, which would break the CLI/MCP clean-stderr contract.
- The conformance core pin `WASM_CORE_REF` (CI, release and deploy
  workflows, kept equal) moves to kaleidl-rs `fd7cdce0` (0.1.36, the
  signed release manifest tranche); the shipped wasm core is rebuilt
  from it. `TESTSUITE_REF` moves to kaleidl-testsuite v0.1.18 (the
  Atheris fuzz target and signed snapshot releases; the vendored
  `vectors/` snapshot is unchanged).

## [0.1.36] - 2027-01-02

### Added

- Release tags and GitHub Releases (kaleidl/kaleidl-ts#185): after
  `npm publish` and the artifact attestations, the `release` workflow
  creates the annotated tag `v<version>` on the release commit and the
  GitHub Release whose body is that version's `CHANGELOG.md` section
  (`scripts/changelog-notes.mjs`), using the job's `GITHUB_TOKEN`
  (`contents: write`). Events created with `GITHUB_TOKEN` do not
  chain-trigger other workflows, so `publish-mcp` and `sbom` are
  dispatched separately once npm is live. A new `release-notes.yml`
  (`workflow_dispatch`, input `tag`) backfills the GitHub Release for an
  existing tag from that tag's `CHANGELOG.md` without publishing
  anything or firing `on: release` workflows; `README.md`, `AGENTS.md`
  and `CONTRIBUTING.md` document the flow.

### Changed

- The conformance core pin `WASM_CORE_REF` (CI, release and deploy
  workflows, kept equal) moves to kaleidl-rs `13a0c1d5` (0.1.35), whose
  YAML loader runs on the safe `yaml_serde` backend; the shipped wasm
  core is rebuilt from it. `TESTSUITE_REF` moves to kaleidl-testsuite
  v0.1.17 (the compiled-profile schema; the vendored `vectors/` snapshot
  is unchanged).

## [0.1.35] - 2027-01-01

### Added

- Signed release attestations (kaleidl/kaleidl-ts#182): after
  `npm publish` the release workflow packs the tarball (`npm pack`),
  generates a CycloneDX SBOM (`npm sbom --sbom-format=cyclonedx`) and
  records GitHub artifact attestations for `kaleidl-*.tgz` — SLSA build
  provenance and the SBOM — with `actions/attest`; `README.md` documents
  the `gh attestation verify` commands alongside npm provenance.

- MCP icons (kaleidl/kaleidl-ts#182): `server.json` and the SEP-2127
  Server Card served at `GET /mcp/server-card` now declare
  `icons: [{ "src": "https://www.kaleidl.org/favicon.svg", "sizes": ["any"], "mimeType": "image/svg+xml" }]`
  (documented in `worker/openapi.json` and `docs/mcp.md`).

### Changed

- Dependency floors refreshed (kaleidl/kaleidl-ts#182): `js-yaml`
  `^5.6.2` (was `^5.6.1`), `parsanol` `^1.8.430` (was `^1.8.200`),
  `rhoella-cldr` `^0.2.57` (was `^0.2.44`). `rhoella` stays `^0.3.61`:
  rhoella 0.3.78+ prints its loud native-fallback warning to stderr
  until its platform packages are published on npm, which would break
  the CLI/MCP clean-stderr contract.
- The conformance core pin `WASM_CORE_REF` (CI, release and deploy
  workflows, kept equal) moves to kaleidl-rs `b93663f9` (0.1.34);
  `TESTSUITE_REF` stays `v0.1.16`.

## [0.1.34] - 2027-01-01

### Added

- MCP Apps extension negotiation (kaleidl/kaleidl-ts#177): the server
  capabilities of both `initialize` and `server/discover` now advertise
  the MCP Apps extension as `extensions: { "io.modelcontextprotocol/ui": {} }`
  (the 2026-07-28 extensions framework, SEP-1724), matching the
  `_meta.ui.resourceUri` metadata the four labeling tools already carry
  and the `ui://kaleidl/label-manifest.html` resource.

- MCP Server Card (kaleidl/kaleidl-ts#177): the hosted Worker serves
  the SEP-2127 Server Card at `GET /mcp/server-card` with media type
  `application/mcp-server-card+json`, the SEP-2127 CORS headers
  (`Access-Control-Expose-Headers: ETag`), `Cache-Control: public, max-age=3600`,
  a strong ETag and `If-None-Match` → `304 Not Modified`. The card names
  `io.github.kaleidl/kaleidl`, reports the package version, title,
  description, website, repository and the `streamable-http` remote at
  `https://api.kaleidl.org/mcp` with the server's supported protocol
  versions (kept consistent with `/health` and `server/discover`).

- Hosted remote in the registry manifest (kaleidl/kaleidl-ts#177):
  `server.json` gains `remotes: [{ "type": "streamable-http", "url": "https://api.kaleidl.org/mcp" }]`
  alongside the npm stdio package.

### Changed

- The Worker's OpenAPI description moves to **OpenAPI 3.2.1** and
  documents the `/mcp/server-card` route with its Server Card schema
  (kaleidl/kaleidl-ts#177).
- Supply-chain hardening (kaleidl/kaleidl-ts#178): a CodeQL workflow
  analyzes `javascript-typescript` on pushes, pull requests and weekly;
  every GitHub Action reference in the workflows and the composite
  `actions/verify` action is pinned to its commit SHA (the tag/branch
  ref is kept as a comment, updated by Dependabot).
- The conformance core pin `WASM_CORE_REF` (kaleidl-rs `9ba2802a`,
  0.1.33) and `TESTSUITE_REF` (v0.1.16) are unchanged.

## [0.1.33] - 2027-01-01

### Added

- MCP Apps label view (kaleidl/kaleidl-ts#170): `label_document`,
  `explain_label`, `lint_document` and `label_report` now carry
  `_meta.ui.resourceUri: "ui://kaleidl/label-manifest.html"`, and the
  server lists and serves that resource with mimeType
  `text/html;profile=mcp-app` (a self-contained view built on
  `@modelcontextprotocol/ext-apps`, inlined at build time by
  `scripts/build-mcp-app.mjs` and checked by `npm run build`). Both the
  stdio server and the hosted Worker serve it in both protocol eras;
  hosts without MCP Apps support keep the existing text and
  `structuredContent` results.

- MCP completions (kaleidl/kaleidl-ts#171): the server advertises the
  `completions` capability and answers `completion/complete` for the
  `kaleidl://conventions/{id}` and `kaleidl://flavors/{id}` resource
  templates and for the prompt arguments of the built-in prompts,
  prefix-filtered and case-insensitive.

- One-click Worker deploy workflow (kaleidl/kaleidl-ts#172):
  `.github/workflows/deploy-worker.yml` builds the wasm core at
  `WASM_CORE_REF`, runs the Worker test suite, deploys with `wrangler`,
  and verifies the live API with `worker/verify-live.sh`.

### Changed

- The conformance core pin `WASM_CORE_REF` (CI and release workflows, kept
  equal) moves to kaleidl-rs `9ba2802a` (0.1.33); `TESTSUITE_REF` moves to
  kaleidl-testsuite v0.1.16 (the SMART Information Model 2.1 crosswalk).
- `docs/mcp.md`, `docs/agents.md`, `README.md` and `worker/README.md`
  document the MCP Apps view, completions and the deploy workflow.

## [0.1.32] - 2027-01-01

### Added

- MCP 2026-07-28 dual-era protocol (kaleidl/kaleidl-ts#161): the shared
  registry (`src/mcp-tools.ts`), the stdio server (`kaleidl mcp`) and the
  hosted Worker (`POST /mcp`) serve the stateless 2026-07-28 revision
  alongside the legacy initialize-based revisions. Modern requests carry
  their protocol version and client information in `_meta`, the server
  implements `server/discover`, every modern result carries
  `resultType: "complete"` and `_meta["io.modelcontextprotocol/serverInfo"]`,
  list results carry `ttlMs`/`cacheScope`, unsupported versions answer
  `UnsupportedProtocolVersionError` (-32022), Streamable HTTP validates
  `Mcp-Protocol-Version`, `Mcp-Method` and `Mcp-Name` (400 `HeaderMismatch`
  -32020 on a mismatch, 404 for an unknown modern method, 405 on
  GET/DELETE), and stdio also negotiates 2025-11-25.

- MCP structured tool output, resources and prompts
  (kaleidl/kaleidl-ts#162): every tool declares a `title`, a JSON Schema
  2020-12 `outputSchema` and `readOnlyHint`/`idempotentHint`/`openWorldHint`
  annotations, and `tools/call` returns `structuredContent` equal to the
  JSON text item (errors keep `isError` + text). The server gains
  `resources/list`, `resources/templates/list` and `resources/read` for
  `kaleidl://sequences`, `kaleidl://conventions[/{id}]` and
  `kaleidl://flavors[/{id}]`, and `prompts/list` / `prompts/get` with the
  `label-document`, `validate-profile` and `choose-profile` prompts.

- Agent distribution conformance (kaleidl/kaleidl-ts#163): `SKILL.md`
  gains `metadata.author` and `metadata.version`, `server.json` ships in
  the npm tarball (`files`), and new tests plus an `agent-distribution` CI
  job validate the skill with the Agent Skills reference validator
  (`skills-ref`) and `server.json` against the pinned MCP Registry schema.

### Changed

- The conformance core pin `WASM_CORE_REF` (CI and release workflows, kept
  equal) moves to kaleidl-rs `f946b959` (0.1.32); `TESTSUITE_REF` moves to
  kaleidl-testsuite v0.1.15 (vector content unchanged from v0.1.14).
- `docs/mcp.md`, `docs/agents.md`, `worker/openapi.json`, `worker/README.md`,
  `README.md`, `AGENTS.md` and the README/pre-commit examples document the
  new MCP surface and version.

## [0.1.31] - 2026-12-31

### Added

- JSON-LD label manifest export (kaleidl/kaleidl-ts#155,
  kaleidl/kaleidl-rs#161, kaleidl/kaleidl-testsuite#151):
  `Result#manifestJsonLd()` and `Result#manifestJsonLdJson()` project
  the label manifest as JSON-LD (`kaleidl-label-manifest-jsonld/1`, the
  fixed envelope and key order), exposed on the CLI as
  `kaleidl label --format jsonld` and on `WasmCore#manifestJsonLd` /
  `#manifestJsonLdCompiled` over the optional wasm `manifest_jsonld`
  exports.

- Hosted MCP endpoint (kaleidl/kaleidl-ts#154): the API worker serves
  stateless MCP Streamable HTTP (JSON-RPC 2.0) at `POST /mcp` over the
  shared 12-tool registry. The registry, input handling and JSON-RPC
  handler live in the edge-safe `src/mcp-tools.ts`, shared with the
  stdio server (`src/mcp.ts` keeps the stdio framing and re-exports the
  same public API). `initialize` negotiates the Streamable HTTP
  revisions 2025-11-25 / 2025-06-18 / 2025-03-26, requests answer JSON,
  notifications answer 202 with no body, GET/DELETE answer
  `405 Allow: POST`, and `MCP-Protocol-Version` is validated.
  `worker/openapi.json`, `docs/mcp.md` and `worker/README.md` document
  the endpoint.

- Agent distribution surface (kaleidl/kaleidl-ts#153): the Agent
  Skills-format skill at `skills/kaleidl-labeling/SKILL.md` (shipped in
  the npm package), the repository guide `AGENTS.md`, the MCP Registry
  manifest `server.json`, the agent surface overview `docs/agents.md`,
  and a README "For AI agents" section. `test/agents.test.ts` verifies
  the skill frontmatter, the MCP tool list against `MCP_TOOLS`, the CLI
  commands named in the skill, the `server.json` structure and its
  version sync with `package.json`.

### Changed

- The conformance core pin `WASM_CORE_REF` (CI and release workflows,
  kept equal) moves to kaleidl-rs `591206d` — the wave-6 core carrying
  the JSON-LD label manifest (`manifest_jsonld`) export.

- Vectors at kaleidl-testsuite v0.1.14: the
  `iso_iec_clause_prefixed_label_style` profile (the ISO/IEC Directives
  Part 2:2021 clause-prefixed numbering variant) and the
  `render_error_label_style` profile, the `clause-prefixed-tree` and
  `render-error-tree` documents, the clause-prefixed expected map, the
  render-error label-report vector and the JSON-LD manifest fixtures
  (`golden-tree-manifest-jsonld.json`,
  `anchors-tree-manifest-jsonld.json`); CI pins `TESTSUITE_REF`
  v0.1.14.

- `server.json` (the MCP Registry manifest, top-level `version` and the
  npm package entry's `version`) moves in step with `package.json`.

## [0.1.30] - 2026-12-31

### Added

- WasmCore document lint, error-tolerant label report and in-memory LML
  module compilation (kaleidl/kaleidl-ts#146, kaleidl/kaleidl-rs#148,
  kaleidl/kaleidl-rs#154): `WasmPkg` carries optional
  `lint_document_json`, `label_report_json` and
  `compile_profile_with_imports` bindings (older packages still load).
  `WasmCore#lintDocument(tree)` wraps `lint_document_json` and returns
  the `DocumentFinding[]` the pure `lintDocument` computes;
  `WasmCore#labelReport(profile, tree, labels?)` returns the
  conformance `{ labels, anchors, errors }` shape of
  `Engine#labelReport`, accepting a profile source (compiled first) or
  a compiled envelope; `WasmCore#compileProfileWithImports(source,
  files, basePath?)` compiles an LML entry source whose `import`
  directives resolve against an in-memory module map and returns the
  `kaleidl-profile-compiled/1` envelope. Each wrapper throws a clear
  "this kaleidl-wasm package predates …" error when the export is
  absent; the wasm-core tests skip gracefully when the package predates
  them and otherwise hold `lintDocument` to the pure document-lint tree,
  `labelReport` to the label-report vector and the pure
  `Engine#labelReport`, and `compileProfileWithImports` over the
  testsuite's `vectors/profiles/modules/` files to the flat twin and
  the modules expected map.

- Hosted API worker routes for document lint, label report, compilation,
  profile catalogues and LML modules (kaleidl/kaleidl-ts#148,
  kaleidl/kaleidl-rs#148, kaleidl/kaleidl-rs#154): `POST /lint-document`
  (`{ document }` → `{ findings }`), `POST /label-report` (→ the
  `label-report.json` shape `{ labels, anchors, errors }`),
  `POST /compile` (→ the `kaleidl-profile-compiled/1` envelope),
  `GET /conventions` and `GET /conventions/<id>`, `GET /flavors` and
  `GET /flavors/<id>` (catalogue summaries or one full record; 404
  `KALEIDL_NOT_FOUND` for an unknown id). Every profile-bearing route
  (`/label`, `/lint`, `/validate`, `/sarif`, `/label-report`, `/compile`)
  accepts an optional `files` object mapping relative LML module paths
  to source text, compiled via `WasmCore#compileProfileWithImports`
  with base path `"."`; `format: "yaml"` with `files` is a 400
  `KALEIDL_INVALID_REQUEST`, and `/lint` and `/sarif` hydrate the
  compiled envelope with `loadProfileCompiled` for the pure lint.
  `worker/openapi.json`, `worker/README.md` and the route tests cover the
  new surfaces (CORS, 1 MiB cap, error envelope and 404/405 semantics
  unchanged).

- CLI `kaleidl label-report` (kaleidl/kaleidl-ts#147,
  kaleidl/kaleidl-rs#136): error-tolerant labeling from the command line
  — `kaleidl label-report [--catalog FILE] [--compiled]
  [--format json|text] PROFILE DOCUMENT`. The default `--format json`
  prints the conformance report shape `{ labels, anchors, errors }` (the
  exact shape of `vectors/expected/label-report.json`) as pretty JSON
  with a trailing newline, labels/anchors in document order and errors
  in document/plan order; `--format text` prints one labeled element per
  line (`id<TAB>assignment<TAB>reference<TAB>anchor`, anchor empty when
  none), then one error per line (`code<TAB>element<TAB>message`,
  element empty when null). The command exits 0 even when `errors` is
  non-empty; usage errors exit 2 and profile/document load failures exit
  1 like `label`. `--compiled` reads a compiled profile and
  `--catalog FILE` passes the optional host label vocabulary.

- MCP server document lint, label report and catalogue tools
  (kaleidl/kaleidl-ts#145): `kaleidl mcp` advertises twelve read-only
  tools. New: `lint_document` (`{ findings: [{ code, severity, element,
  message }] }`, the document lint of `lintDocument`); `label_report`
  (`{ labels, anchors, errors }`, the `label-report.json` shape of
  `Engine.labelReport`, with the optional host `labels` vocabulary);
  `list_conventions` / `get_convention` and `list_flavors` /
  `get_flavor` (the built-in convention and Metanorma flavor
  catalogues; an unknown id is a tool error `KALEIDL_UNKNOWN_CONVENTION`
  / `KALEIDL_UNKNOWN_FLAVOR` with `isError: true`). The protocol
  surface, JSON-RPC error semantics, `readOnlyHint` annotations and the
  dependency-free CJS-safe server are unchanged; `docs/mcp.md` documents
  the new tools, schemas and examples.

- Library-level convention and flavor catalogues (kaleidl/kaleidl-ts#144,
  kaleidl/kaleidl-testsuite#121, kaleidl/kaleidl-testsuite#133): the
  library entry exports `CONVENTIONS_SCHEMA`, the `Convention` type,
  `conventions()` and `convention(id)` over the seven-convention
  `kaleidl-conventions/1` library, and `FLAVORS_SCHEMA`, the `Flavor`
  type, `flavors()` and `flavor(id)` over the 36-profile
  `kaleidl-flavors/1` Metanorma corpus (stable id order). The embedded
  catalogue schema tags are validated, and the accessors return frozen
  arrays of frozen `{ id, title, description, lml, yaml }` records so
  callers cannot mutate the embedded catalogues. The CLI's
  `profile list` and `init` read the same accessors (output unchanged).

- Metanorma flavor profiles in the CLI (kaleidl/kaleidl-ts#140,
  kaleidl/kaleidl-testsuite#133): `kaleidl profile list --flavors`
  prints the 36-flavor catalogue synced from the testsuite's
  `data/flavors.json` (`kaleidl-flavors/1`) — one
  `id<TAB>title<TAB>description` line per flavor, in stable id order
  (whitespace runs in the multi-line descriptions are collapsed to
  single spaces; `--json` given the raw `{id, title, description}`
  entries). `--conventions` selects the convention catalogue
  explicitly and `--conventions`/`--flavors` are mutually exclusive.
  `kaleidl init --flavor <id> [--format lml|yaml] [--out FILE]` writes
  a flavor's profile source (LML by default, the YAML realization with
  `--format yaml`); an unknown flavor exits 2 naming the valid ids, and
  `init` takes either a convention argument or `--flavor`, not both.
  The catalogue is vendored as `data/flavors.json` and generated into
  `src/flavors-data.ts` by `scripts/sync-flavors.mjs` (with a `--check`
  gate wired into `npm run build`, the `sync-conventions.mjs` pattern).
  Conventions are unchanged.

### Changed

- The conformance core pin `WASM_CORE_REF` (CI and release workflows,
  kept equal) moves to kaleidl-rs `f42a0e8` — the wave-5 core carrying
  `lint_document_json`, `label_report_json` accepting compiled
  envelopes, and `compile_profile_with_imports`.

- Vectors at kaleidl-testsuite v0.1.12 (the Metanorma flavor profile
  corpus: 36 real flavor profiles with probe trees and expected maps);
  CI pins `TESTSUITE_REF` v0.1.12.

## [0.1.29] - 2026-12-31

### Added

- Convention profiles in the CLI (kaleidl/kaleidl-ts#128,
  kaleidl/kaleidl-testsuite#121): `kaleidl profile list [--json]` prints
  the seven-convention catalogue synced from the testsuite's
  `data/conventions.json` (`kaleidl-conventions/1`) — one
  `id<TAB>title<TAB>description` line per convention (`ietf-rfc`,
  `ieee-sa`, `legal`, `patents`, `academic`, `book`, `markdown-docs`),
  or a JSON array of `{id, title, description}` entries with `--json`.
  `kaleidl init <convention> [--format lml|yaml] [--out FILE]` writes
  the convention's profile source (LML by default, the YAML realization
  with `--format yaml`) to `FILE` or stdout; an unknown convention
  exits 2 with the valid ids. The catalogue is vendored as
  `data/conventions.json` and generated into `src/conventions-data.ts`
  by `scripts/sync-conventions.mjs` (with a `--check` gate wired into
  `npm run build`, the `sync-builtins.mjs` pattern).

- MCP server (kaleidl/kaleidl-ts#126): `kaleidl mcp` runs a Model Context
  Protocol server over stdio — newline-delimited JSON-RPC 2.0 on
  stdin/stdout with no SDK and no new dependencies (`src/mcp.ts`, wired
  in `src/cli-core.ts`). It answers `initialize` (echoing a supported
  `protocolVersion` — `2025-06-18`, `2025-03-26` or `2024-11-05` — else
  `2025-06-18`, with `capabilities: { tools: {} }` and `serverInfo`),
  `notifications/initialized`, `ping`, `tools/list` and `tools/call`,
  with standard JSON-RPC errors (-32700 parse error, -32600 invalid
  request, -32601 method not found, -32602 invalid params) and MCP
  tool-error results (`isError: true`, text `CODE: message`) for
  runtime failures. Six read-only tools (`annotations: { readOnlyHint:
  true }`): `validate_profile`, `lint_profile`, `label_document`,
  `format_lml`, `list_sequences` and `explain_label`. Profile input is
  source text (`format: "lml"` default or `"yaml"`); documents take the
  testsuite JSON tree as an object or JSON string; `labels` carries an
  optional host vocabulary. `docs/mcp.md` documents the protocol, client
  configuration and per-tool examples; `test/mcp.test.ts` drives the
  CLI subcommand over child_process.

- Integrations: `kaleidl/remark`, a GitHub Action and a pre-commit hook
  (kaleidl/kaleidl-ts#125): `kaleidl/remark` (`src/remark.ts`, ESM-only
  like `kaleidl/sarif`) exports `remarkKaleidl(options)` — a
  remark/unified transformer `(tree) => tree` with no remark/unified
  dependency, numbering headings (`headingTypes`: depth 1 `clause`,
  2–6 `subclause`), tables (`numberTables`) and `data.kaleidlType`
  blocks from an LML or YAML profile source; explicit ids
  (`data.hProperties.id` / `data.kaleidlId`) or text slugs with `-2`,
  `-3` collision suffixes (`table-<n>` for tables); the host `labels`
  vocabulary; `data.kaleidl = { assignment, reference }` on every
  labeled node; assignment-prefixed headings (`prefixHeadings`) and
  `#id` link rewriting to the reference label (`rewriteLinks`). The
  composite action `actions/verify` runs `kaleidl verify`, lints the
  profile to SARIF (`lint`, `sarif-file`) and optionally uploads it with
  `github/codeql-action/upload-sarif@v4` (`upload-sarif`); the
  `kaleidl-verify` pre-commit hook (`.pre-commit-hooks.yaml`) runs
  `npx --yes kaleidl verify` with `pass_filenames: false` and
  `require_serial: true`. Docs: `docs/remark.md`,
  `actions/verify/README.md`, `docs/pre-commit.md` and README sections.

- Engine parity: anchors, document lint and error-tolerant labeling
  (kaleidl/kaleidl-ts#123, kaleidl/kaleidl-rs#136): a `Labeller`'s
  optional `anchor` inline template pattern renders after the local
  label (same placeholders plus `self`, target markers resolved) and is
  made document-unique with `base`, `base-2`, `base-3`, … suffixing (an
  empty rendering assigns none); the property round-trips the YAML, LML
  and compiled loaders; `Label.anchor`, the manifest's `anchor` member
  and `Result.anchorsByElementId()` expose it, and `relabel` recomputes
  anchors so it equals a fresh label. `lintDocument(tree)` checks a
  content tree with no profile (`missing_element_id`,
  `duplicate_element_id`, `self_target`, `dangling_target`, in
  depth-first pre-order). `Engine.labelReport(tree)` returns
  `{ result, errors }`, recording a per-element rendering failure as a
  `LabelError` (`element`, `code`, `message`) and omitting only that
  element while a planning failure yields an empty result and the
  single planning error. Precono gains the four document lint
  `KALEIDL_*` codes and the `kaleidl.element` extension, plus
  `documentLintDiagnostics` / `labelErrorDiagnostics`. The CLI adds
  `kaleidl diff OLD_PROFILE NEW_PROFILE DOCUMENT` (`--format text|json`)
  and `kaleidl lint-document DOCUMENT` (`--format text|json|sarif`),
  and `manifest` / `label --format manifest` include `anchor`.

- Standalone `kaleidl lsp` language server and tree-sitter grammar
  (kaleidl/kaleidl-ts#124): the LML server core and protocol session are
  ported to TypeScript (`src/lsp-core.ts`, `src/lsp-server.ts`) and
  exposed as `kaleidl/lsp` (ESM + CJS, node loaders; `createLspServer`
  and the core functions for embedders). A new `kaleidl lsp [--stdio]`
  subcommand serves LSP over `Content-Length`-framed stdin/stdout —
  diagnostics, completion, hover, document symbols, definition, code
  actions, formatting, references, rename and semantic tokens — writing
  only protocol frames to stdout and exiting 0 after `shutdown`/`exit`
  (1 otherwise). The VS Code extension's `server.js` is a thin adapter
  over `kaleidl/lsp`, and `editors/vscode/lib/lsp-core.js` re-exports the
  packaged core. A new `editors/tree-sitter-lml/` tree-sitter grammar
  covers the LML profile syntax (instance headers, `import`/`override`
  modules, `isa`, values, `definition` blocks, comments) with generated
  `src/parser.c`, highlight/locals queries, corpus tests and a
  `tree-sitter` CI workflow.

### Changed

- The wasm core pin moves to `375fa10` (kaleidl/kaleidl-rs#136:
  anchors, document lint and error-tolerant labeling; plus the c-abi
  `lint_document`/`label_report` ops, the convention CLI `profile list`
  / `init`, and the anchor-only `%target` marker fix): both workflows
  build the pinned core at the new `WASM_CORE_REF`. The core's manifest
  records now carry `anchor`, so the wasm-core test compares the
  wrapper's manifest to the core's directly (the pre-anchor shape
  mapping is a no-op when the core emits anchors) and the hosted API
  test expects the `anchor` member, documented in `worker/openapi.json`.
- The vendored conformance vectors move to kaleidl-testsuite v0.1.11
  (the convention profile library and the anchors, document-lint and
  label-report vectors): `TESTSUITE_REF` and the vendored `vectors/`
  snapshot move together.

## [0.1.28] - 2026-12-30

### Added

- Precono 0.1.2 classification, fixes and SARIF (kaleidl/kaleidl-ts#107):
  `PRECONO_PROFILE` declares the `classification` of the `kaleidl.profile`
  channel (`internal`) and the `kaleidl.path` (`internal`) /
  `kaleidl.instance` (`public`) extensions; every diagnostic and
  `LogEvent` carries its `classification` (a message carrying the profile
  path or emitted on `kaleidl.profile` is `internal`, everything else
  `public`); a lint diagnostic whose finding has a machine-applicable
  remedy carries a Precono `Fix` — an `unreachable_instance` deletes the
  instance through an abstract `Location` symbol (no replacement text),
  validated by the SDK's `parseFix`; and `kaleidl/sarif` (`src/sarif.ts`,
  ESM like `kaleidl/wasm` — `precono` is ESM-only, so the pure entry
  keeps importing it for types only) exposes `diagnosticsSarif` /
  `lintSarif` through the SDK's `toSarif`.
- LSP code actions, formatting, references/rename and semantic tokens
  (kaleidl/kaleidl-ts#108): the language server advertises and answers
  `textDocument/codeAction` (quick fixes from the Precono `fix` on lint
  diagnostics, mapping the abstract `Location` symbol to the instance's
  header block as a `WorkspaceEdit`), `textDocument/formatting` (the
  canonical LML via `profileToLml` when the document parses, leaving
  module documents with `import` untouched),
  `textDocument/references` and `textDocument/rename` (an instance name
  in its header and every `ref:(Name)` / bare symbol reference site),
  and `textDocument/semanticTokens/full` (headers, types, keywords,
  properties, `%placeholder` / `{token}` tokens, references, comments
  and numbers); diagnostics carry their check `code` and Precono `fix`.
  A new `VS Code extension` workflow packages `editors/vscode` as a
  `.vsix` artifact with `@vscode/vsce`, never publishing to a
  marketplace.
- `kaleidl` command line (kaleidl/kaleidl-ts#109): the package ships a
  `kaleidl` bin (`src/cli.ts` → `dist/cli.js`, compiled in the dual
  build without `import.meta` or top-level await) mirroring
  kaleidl-ruby's CLI — `label` (json/text/manifest, `--catalog`,
  `--compiled`), `verify` (`--labels`, `--json`), `compile`, `to-lml`,
  `validate` (`--json`), `lint` (text, `--json`, or SARIF 2.1.0 via
  `kaleidl/sarif` with `--sarif`) and `version`; the pack smoke
  installs the tarball and runs the installed bin.

### Changed

- The wasm core is size-optimized (kaleidl/kaleidl-rs#128): the release
  workflow's `WASM_CORE_REF` now matches CI's (`8f0c630…`, replacing the
  stale `3984307…`), both workflows build the pinned core with the
  size-optimized release profile (`opt-level = "z"`, `lto = true`,
  `codegen-units = 1`, `panic = "abort"`, `strip = true` — the settings
  the kaleidl-rs wasm manifest now declares) and run pinned
  `wasm-opt -Oz` (binaryen `version_134.a`) over the wasm-bindgen
  output. Measured on the 0.1.27 core (`wasm-bindgen --target web`
  output): default release profile 5,049,383 bytes raw / 1,476,114
  `gzip -9`; size profile 2,921,936 / 942,769; size profile plus
  `wasm-opt -Oz` 2,642,383 / 1,003,432.

## [0.1.27] - 2026-12-30

### Added

- VS Code language support for LML modules and the cross-reference
  placeholders (kaleidl/kaleidl-ts#101): the language server loads a
  module document through `loadLmlWithBase` with the document's
  directory, so `import "path"` resolves next to it (a missing import is
  diagnosed); the `override Type "Name" { … }` header form is matched by
  symbols, hover and go-to-definition; completion offers `import`,
  `override` and the `%n`/`%pn`/`%h`/`%parent`/`%self`/`%target…`
  placeholders; hover describes the placeholders; the TextMate grammar
  scopes `import`, `override` and the `%target…` tokens.
- Precono (P4) diagnostics and channels (kaleidl/kaleidl-ts#102):
  `PRECONO_PROFILE` / `preconoProfile()` expose the `kaleidl` profile
  fragment (source `kaleidl`, the `KALEIDL_ERROR`, `KALEIDL_PARSE_ERROR`,
  `KALEIDL_RESOLUTION_ERROR`, `KALEIDL_SEQUENCE_EXHAUSTED` codes, the
  five lint `KALEIDL_*` codes, the `kaleidl.instance` / `kaleidl.path`
  extensions and the `kaleidl.profile` channel) for
  `precono.validateProfile` and `precono.Registry`; `diagnosticFor(error)`
  / `error.diagnostic` return the precono `Diagnostic` for each error
  kind, and `diagnosticForFinding` / `lintDiagnostics` map `lint`
  findings to their declared codes; `ChannelLogger` / `log` emit
  `LogEvent` values on the declared channels only, level-filtered, to a
  host-installed handler (`setChannelHandler` / `withChannelHandler`,
  a `NullHandler` by default — nothing is printed); `loadProfile(path)`
  emits the `kaleidl.profile` profile-load event. The `precono` 0.1.1
  package joins the runtime dependencies (imported for types only, so
  the pure entry stays platform-free).

### Changed

- Vectors at kaleidl-testsuite v0.1.10 (the LML modules, collection
  cross-references and label manifest tranche); CI pins `TESTSUITE_REF`
  v0.1.10.

### Fixed

- `PRECONO_SCHEMA_VERSION` follows Precono 0.1.2 (schema 0.3.0, which
  added the optional `classification`/`fix` fields to diagnostics and
  the optional `classification` to log events); the lockfile resolves
  `precono` 0.1.2.

## [0.1.26] - 2026-12-28

### Changed

- The vendored LML `ladl` grammar artifact follows parsanol/grammars'
  re-baked capture-token seal (`sha256:8589c19b…`, parsanol 1.8.18.3):
  the registry's `ladl` grammar marks every lexical keyword and
  punctuation token as a named capture, so the tree mapper strips those
  capture-only nodes (`decapture`) and unwraps the `definition`
  shorthand's key capture before mapping — the profile model and every
  label are unchanged.
- A document of blank lines is the empty profile: `loadLml("")`, `loadLml("\n")`
  and `loadLml("  \n\n")` all load, as the pure-Ruby reference reads them —
  the LML tree mapper skipped comment nodes but refused the parse tree's
  bare whitespace span, so the canonical LML of the empty profile (a single
  newline) did not read back (the core's LML fuzz target found it,
  kaleidl/kaleidl-rs#113; kaleidl-ts mirrors the fix).

### Added

- LML modules (kaleidl/kaleidl-rs#87): a profile may be a module — a
  top-level `import "path"` directive adopts another LML file's instances
  (resolved relative to the importing file's directory, depth-first; a
  diamond loads once; a cycle is an error) and an `override` keyword on
  an instance replaces the same-named imported instance at its position
  (same type required); an unmarked duplicate name is refused.
  `loadLmlFile`/`loadProfile` resolve modules, `loadLmlWithBase(source,
  basePath)` is the string API with a base directory, and `lml.ts` maps
  the new artifact seal `sha256:1b1e67d3…` (`lmlModuleFromTree`).
- Cross-references (kaleidl/kaleidl-rs#103): `Element.target` names
  another element of the same content tree; label templates read its
  label through the `%target` placeholders — `%target` (the target's
  reference form), `%target_assignment`, `%target_h` and
  `%target_parent` — resolved after the whole walk from the id-keyed
  label map; `Engine#relabel` re-renders when a target is present and
  `elementJson` carries `target` to the wasm core.
- The wasm core ships inside this package as the `kaleidl/wasm` export
  (kaleidl/kaleidl-rs#79): the release workflow builds it from kaleidl-rs
  at `WASM_CORE_REF` into `wasm/` (wasm-bindgen `--target web`) — the
  bare-name distribution, no separate `kaleidl-wasm` package.

- CLDR in the wasm core (kaleidl/kaleidl-rs#102): `WasmCore#loadCldrData(manifest, artifacts)`
  installs the rhoella-cldr package from memory — the manifest text and
  each fetched artifact under its manifest path — so the core resolves
  the plural selectors itself instead of the caller falling back to the
  pure engine; every read stays checksum-verified against the manifest.
- Incremental relabel (kaleidl/kaleidl-rs#91): `Engine#relabel(path,
  subtree)` re-labels one replaced subtree from the checkpoint the last
  `label` (or `relabel`) left — `path` is the child-index path from the
  root — and `result` / `labels` then equal a full `label` of the edited
  tree (test/relabel.test.ts: every subtree of the 15 vector documents,
  three edits each, chained). `WasmCore#session(profile, tree, labels)`
  returns a `WasmSession` over the core's `Session`: `relabel(path,
  subtree)` runs the same incremental relabel in the conformance core.
  The wasm pin moves to 5e7bf9a (the core `Session`).
- Profile lint (kaleidl/kaleidl-rs#101): `lint(profile)` — the same checks and codes as the core's `kaleidl::lint` (`unreachable_instance`, `context_without_labeller`, `labeller_without_template`, `duplicate_labeller_id`, `sequence_shadows_builtin`), most severe first; exported from the engine and surfaced as diagnostics by the LML language server (each finding located at the header of the instance it names), with `test/lint.test.ts`.

- Compiled profiles in the TypeScript port (kaleidl/kaleidl-rs#92):
  `profileToCompiled(profile)` writes the core's `kaleidl-profile-compiled/1`
  envelope, `loadProfileCompiled(source)` restores the Profile with the
  loaders' validation (a foreign schema tag is a `ParseError`, an
  unresolved `{ref:}` a `ResolutionError`) — byte-identical to the Rust
  core's output on the vector profiles; `WasmCore.compileProfile(source)`
  and a compiled profile accepted wherever the source text goes (the
  grammar is skipped on every label).
- The LML language server (kaleidl/kaleidl-ts#73): `editors/vscode` is
  no longer syntax-only — `server.js` (the `kaleidl-lsp` bin, stdio)
  serves diagnostics from the engine's own errors (the parser's
  line/column; the validators' errors located at the instance they
  name), completion of the declared instance names and the built-in
  sequences inside `ref:(…)`, of the model types after `<` / `isa` and
  of the keywords, hover with an instance's type and properties,
  document symbols (every instance, its block as the range) and
  go-to-definition from `ref:(Name)` to the header. The core is
  `lib/lsp-core.js` (pure functions over the text and the loaded
  profile); `main.js` is the client. Tests: the core over the vectors
  (`test/lsp.test.mjs`) and the server over stdio
  (`test/lsp-server.test.mjs`); the CI `editors` job runs them against
  the built package. The extension depends on `kaleidl` (`file:../..`)
  and the vscode-languageserver packages.
- The wasm core (kaleidl/kaleidl.github.io#115): `WasmCore` wraps the
  `kaleidl-wasm` package (the kaleidl-rs conformance core, wasm-bindgen
  `--target web`) and returns the same `Result` of the same `Label`
  records the pure engine does — `label(profileSource, tree, labels?)`,
  `manifest()`, `manifestJson()`, `version` — with the profile source
  parsed by the core itself (LML or YAML). `test/wasm-core.test.ts` holds
  it to the pure engine over the vector sets (skipping when no package
  is built); the CI `wasm-core` job builds the package from kaleidl-rs at
  `WASM_CORE_REF` and runs it.
- Explainable labels (kaleidl/kaleidl-rs#85): `Result.manifest()` keys
  every labeled element's full record (`assignment`, `reference`,
  `hierarchical`, `sequence_value`, `position`, `labeller_id`) by element
  id in document order; `Result.manifestJson()` is the same map as pretty
  JSON — byte-identical to the core's `manifest` bin; `labelManifest(label)`
  is one label's record (`ManifestEntry`).
- LML syntax highlighting (kaleidl/kaleidl-ts#70): `editors/vscode/` is a
  syntax-only VS Code extension (`kaleidl-lml`) carrying the TextMate
  grammar `syntaxes/lml.tmLanguage.json` for `source.lml` — the
  `instance Name < Type {` and `instance "Name" { isa Type;` forms, the
  typed positional `LabelStyle "Name" {`, `key = value` / `key "value"`
  properties, `ref:(Name)` references, numbers, `//` comments, the
  `definition { … }` prose block, and the `%n` / `%pn` / `%h` /
  `%parent` / `%self` and Fluent `{token}` string placeholders.
  `test/tokenize.test.mjs` tokenizes the vendored `.lml` profiles with
  vscode-textmate and asserts the scopes; the CI `grammar` job runs it.
- Dependency floors raised: `js-yaml` ^4.3.3, `parsanol` ^1.8.200,
  `rhoella` ^0.3.61, `rhoella-cldr` ^0.2.44; dev floors `@types/node`
  ^22.20.8, `tsx` ^4.23.16, `typescript` ^5.9.3.
- Added `engines: { node: ">=22" }` to `package.json`.
- CI/release hygiene: least-privilege `permissions`, per-PR concurrency,
  a serialized release concurrency group, aligned `actions/checkout@v7`,
  and a Dependabot config (github-actions + npm).

## [0.1.25] - 2026-12-22

- Version aligned to the fleet-wide 0.1.25 line (no functional change;
  the release carries Ractor support in the Ruby runtimes and the Ruby
  4.1 CI matrices).

## [0.1.24] - 2026-12-22

- Version aligned to the fleet-wide 0.1.24 line (no functional change;
  the release carries the kaleidl-py parsanol 1.8.19.1 requirement bump).

## [0.1.23] - 2026-12-22

- Added: `profileToLml` and `writeInstance` (exported from the package
  root) — write a loaded profile back to canonical LML. The writer emits
  `ref:(Name)` tokens for reference paths and round-trips: parsing the
  output yields the same instance data and the same labels.

## [0.1.22] - 2026-12-20

- Changed: the sealed LML grammar artifact is re-vendored from the
  parsanol/grammars `ladl` flavor (the MN 112 LADL labeling-profile
  realization; the old `lml` flavor name collided with LutaML): grammar
  `Ladl`, compiled with parsanol 1.8.18.2, artifact
  `sha256:96883b51d784aafc914a7cc1cfe0e5635382946a8ad27c972eb4370e5cb1d479`.
  The LML tree mapper reads the `definition_text` body of definition prose
  blocks and skips the comment captures the artifact now carries.

## [0.1.21] - 2026-12-19

- Changed: vectors at kaleidl-testsuite v0.1.9 (the
  `isa_syntax_label_style` profile pair); CI pins `TESTSUITE_REF` v0.1.9.
- Added: `Labeller.parent_separator` (MN 112 "Hierarchical paths") — the
  separator joining a labeller's value to its parent's hierarchical path,
  overriding the parent's `hierarchical_separator` (e.g. subfigures
  "1-1"); vectors synced to kaleidl-testsuite v0.1.8.
- Added: the sealed LML grammar allows whitespace and comments around
  the `ref:` reference tokens (`ref : (Name)`), matching the pure-Ruby
  parser.
- Added: the sealed LML grammar accepts integer array items
  (`values = [1, -2]`), matching the pure-Ruby parser.
- Added: the sealed LML grammar restricts the `definition` shorthand to
  the `definition` key and accepts `definition = "..."` as an ordinary
  assignment.
- Added: the sealed LML grammar artifact accepts negative integers
  (descending sequence `increment`, negative condition thresholds),
  matching the pure-Ruby parser.
- Fixed: a catalog message reference keeps the bundle locale, so a plural
  selector inside a referenced message resolves through the catalog's
  `_locale` (rhoella updated to 0.3.40).
- Added: the sealed LML grammar artifact and mapper accept the
  lutaml-lml `isa Type;` body statement form alongside the MN 112
  headers (quoted or bare names; a header `< Type` takes precedence, the
  last `isa` wins).
- Fixed: the golden parity loop runs the newest vector sets —
  ledger-financial, i18n-sota and cldr-plurals — and `npm test`
  registers the CLDR-plurals suite (test/cldr-plurals.test.ts).
- Added: `Labeller.hierarchical_separator` and the `%h` hierarchical-path
  placeholder (MN 112 "Hierarchical paths") — the mixed ancestor join
  "A 1", "A 1.1".
- Added: `Profile.style`, `Profile.element` and `Profile.label` typed
  lookups (the gem's Profile tables over LabelStyle, ContentElement and
  Label instances).
- Added: `Resolver` parity with the gem — LabelStyle reference and
  labeller-context validation at construction, plus `contextName`,
  `contextsWithParent`, `contextsNamed`, `lookupSequence`, `sequenceValue`,
  `descendantLabeller` and `parentLabellerName`.
- Added: `Label.contentElement` carries the id of the labeled element
  (the gem's `content_element`), beside the Result identity lookup.
- Changed: built-in sequences, labeling formats and the default label
  vocabulary load from the shared `builtins.json` SSOT via the generated
  `src/builtins-data.ts` module; no sequence or format tables are
  hard-coded.
- Added: `Engine` accepts a `Profile` or an existing `Resolver` and
  exposes `engine.resolved`; `Element.labelContext` aliases `context`
  (constructor init too).
- Added: `loadProfile` and `profileFromLmlTree` enforce the MN 112
  "Validation" rejection list — wrong schema or missing/extra keys,
  duplicate instance names, unknown model types, malformed or
  unresolved `{ref:}` references, YAML aliases/custom tags and repeated
  mapping keys.

## [0.1.18] - 2026-12-15

- Changed: the Fluent catalog layer is the **rhoella engine** (the npm
  `rhoella` package): selectors resolve exact matches first, then the
  CLDR cardinal plural category of an integer value under the
  catalog's `_locale` (metanorma/docs#28), then the default arm; the
  hand-rolled tables and scanners are deleted, and the contract's
  profile errors read rhoella's parse. `rhoella-cldr` rides along for
  the sealed plural tables (the node entry wires it; browser hosts
  provide a reader).
- Changed: the catalog nesting bound counts from the entry pattern —
  a six-message chain renders, a seventh refuses.
- Changed: vectors at kaleidl/kaleidl-testsuite v0.1.6 (the
  cldr-plurals-tree set); CI pins `TESTSUITE_REF` v0.1.6.

## [0.1.15] - 2026-12-13

- Changed: the Fluent catalog semantics aligned with the core
  (metanorma/docs#25) — an unknown variable renders the sigil literal
  `{$name}` (Fluent's soft fallback), and the labeller bindings (`n`,
  `pn`, `parent`, `self`) render empty when unbound.

## [0.1.14] - 2026-12-12

- Added: `ChineseLedgerFinancialNumericSequence` (metanorma/docs#23), the
  financial-instrument form of the Chinese ledger numerals — 10 壹拾,
  11 壹拾壹, 105 壹佰零伍, 1010 壹仟零壹拾 — over the 10^4-group CJK
  composer with the `mandatoryUnitOnTens` and `zeroOnEmptyPosition`
  grammar flags; the 万/亿 group lift also fixes a latent panic every
  CJK form had at ≥ 10000.
- Changed: conformance vectors vendored at kaleidl/kaleidl-testsuite
  v0.1.4 (the ledger-financial-tree set, wired into the golden parity
  suite; CI pins `TESTSUITE_REF` v0.1.4).

## [0.1.12] - 2026-12-12

- Added: the fourteen amended built-in sequences (metanorma/docs#16, the enclosed numeral sequences, and #17, the extended built-in numeral systems; mirroring the core) — the enclosed families (circled 1–20 U+2460+ then 21–35 U+3251+ and 36–50 U+32B1+, parenthesized 1–20 U+2474+ then "(n)", CJK circled 1–10 U+3280+ then the Chinese compounds), the seven positional digit mappings through their zero code point (Thai, Devanagari, Bengali, Khmer, Lao, Myanmar, and the right-to-left extended Arabic-Indic), the additive letter-numeral traditions with the Armenian and Georgian value tables (verbatim from CLDR's `%armenian-upper`/`%georgian`), the Ethiopic tens+units composition, and the Chinese ledger numerals over the shared East-Asian compound grammar.
- Changed: conformance vectors vendored at kaleidl/kaleidl-testsuite v0.1.3 (the numerals-2-tree set, wired into the golden parity suite; CI pins `TESTSUITE_REF` v0.1.3).

## [0.1.11] - 2026-12-11

- Added: the explicit element number — an author's `number="3bis"` renders verbatim as the element's value and `%n`, chains into the descendants' hierarchical labels, and an all-digit number moves the counter (so the next sibling follows on from it); mirrors the core (kaleidl/kaleidl-ts#14).
- Changed: conformance vectors vendored at kaleidl/kaleidl-testsuite v0.1.2 (the explicit-number-tree set, wired into the golden parity suite; CI pins `TESTSUITE_REF` v0.1.2).
- Changed: version aligned to the fleet-wide 0.1.11 line (0.1.10 was never published on npm).

## [0.1.9] - 2026-12-10

- Changed: version aligned to the fleet-wide 0.1.9 line (0.1.5–0.1.8 were never published on npm).

## [0.1.4] - 2026-12-09

- Conformance: vendor kaleidl/kaleidl-testsuite v0.1.1 and wire the sequence-zoo, GB/T 1.1—2020, and JIS Z 8301:2019 vector sets into the golden parity suite (CI pins `TESTSUITE_REF` v0.1.1).
- Parity: raise on unknown conditions, the `element_count` condition family, and a dispatching node loader; the `KaleidlError` taxonomy (kaleidl/kaleidl#28.3, PR #8).
- API: the `Result`/`Label` surface, profile tables, public sequences, and `Element` completeness (kaleidl/kaleidl#28.3, PR #9).
- Release workflow: install devDependencies before publish (the prepack build needs tsc).

## [0.1.3] - 2026-11-30

- Packaging: compiled dual ESM/CJS with an exports map, pack smoke, and the artifact seal check in the build (kaleidl/kaleidl#31).
- Normalize the parslet flattening law in the LML mapper: single-iteration repetitions map instead of vanishing; regression-tested.

## [0.1.2] - 2026-11-30

- LML parsing: the textual MN 112 realization is parsed through the sealed parsanol LML artifact (`src/lml-artifact.ts` + `src/lml.ts`), engine-equivalent to the YAML path.
- Golden parity across the full testsuite: vectors consumed from the pinned kaleidl/kaleidl-testsuite v0.1.0.
- Split the node file loaders into `src/node.ts`; `index.ts` stays browser-pure.

## [0.1.1] - 2026-11-29

- MN 112 labeling engine port: initial TypeScript port, association-chain resolution with parent-labeller fallback, the faithful reference-algorithm port with the full sequence model (numeric instances, cycle, base, character sequences).
- Vendored conformance vectors (golden tree, MN 112-A, multi-annex, Directives Part 2, list levels, sequences, vocab; expansion and French tranche) with the CI parity gate re-verifying them against the pinned kaleidl/kaleidl-testsuite.
- Label catalog values are Fluent message patterns; Fluent message resolution.
- First npm release as `kaleidl` (MIT, main/types entry points).

[Unreleased]: https://github.com/kaleidl/kaleidl-ts/compare/v0.1.12...HEAD
[0.1.12]: https://www.npmjs.com/package/kaleidl/v/0.1.12
[0.1.11]: https://www.npmjs.com/package/kaleidl/v/0.1.11
[0.1.9]: https://www.npmjs.com/package/kaleidl/v/0.1.9
[0.1.4]: https://www.npmjs.com/package/kaleidl/v/0.1.4
[0.1.3]: https://www.npmjs.com/package/kaleidl/v/0.1.3
[0.1.2]: https://www.npmjs.com/package/kaleidl/v/0.1.2
[0.1.1]: https://www.npmjs.com/package/kaleidl/v/0.1.1
