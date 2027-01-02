# kaleidl (TypeScript)

[![ci](https://github.com/kaleidl/kaleidl-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/kaleidl/kaleidl-ts/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/kaleidl)](https://www.npmjs.com/package/kaleidl)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Kaleidl computes every clause, annex, figure, table, note and list label
of your document from one declarative profile: describe once how your
document family counts, walk your content tree through the engine, and
read back every label and cross-reference string. The same profile gives
the same labels in Ruby, Python, Rust and TypeScript.

This package implements MN 112, the published specification for document
labeling (LADL). It runs in the browser and in Node, and is the same
engine that powers the [Kaleidl playground](https://www.kaleidl.org/playground).

## Installation

```sh
npm install kaleidl
```

Five entry points: `kaleidl` (the platform-free core — use it in the
browser), `kaleidl/node` (file loaders, Node only), `kaleidl/lsp` (the
LML language server — core, protocol session and stdio transport, Node;
ESM and CJS), `kaleidl/sarif` (the Precono SARIF projection, ESM — see
[Diagnostics, channels and SARIF](#diagnostics-channels-and-sarif)) and
`kaleidl/remark` (the remark/unified Markdown numbering plugin, ESM —
see [Markdown numbering with remark](#markdown-numbering-with-remark)).

## For AI agents

- **Agent Skill** — [`skills/kaleidl-labeling/SKILL.md`](skills/kaleidl-labeling/SKILL.md):
  labeling, cross-referencing, validating and linting MN 112 (LADL) profiles
  and document trees with the CLI, library and MCP server; install it with
  `npx skills add kaleidl/kaleidl-ts`.
- **Repository guide** — [`AGENTS.md`](AGENTS.md): layout, build and test
  commands, and conventions for coding agents working on this repository.
- **MCP server** — `kaleidl mcp` serves twelve read-only tools, the
  catalogue resources, an MCP Apps label view
  (`ui://kaleidl/label-manifest.html`, advertised in
  `capabilities.extensions["io.modelcontextprotocol/ui"]`) and three worked
  prompts over stdio ([docs/mcp.md](docs/mcp.md)); register it with
  `claude mcp add kaleidl -- npx -y kaleidl mcp`. The hosted Streamable
  HTTP endpoint (`https://api.kaleidl.org/mcp`) serves the same surface and
  an [MCP Server Card](https://modelcontextprotocol.io/seps/2127-mcp-server-cards)
  at `GET /mcp/server-card`. The MCP Registry manifest is
  [`server.json`](server.json) (the npm stdio package plus the hosted
  `remotes` entry); [docs/agents.md](docs/agents.md) maps all the agent
  surfaces and the discovery paths (`/mcp/server-card`,
  `/.well-known/api-catalog`, `/.well-known/ai-catalog.json`).
- **Agent distribution validation** — CI runs the Agent Skills reference
  validator
  (`npx -y skills-ref@0.1.5 validate skills/kaleidl-labeling`) and validates
  [`server.json`](server.json) against the pinned MCP Registry schema
  (`https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`);
  `test/agent-distribution.test.ts` keeps the skill's `metadata.version` and
  the manifest in sync with `package.json` and checks that both ship in the
  npm tarball. The `publish-mcp` workflow publishes `server.json` to the MCP
  Registry via GitHub OIDC after the matching npm version is live.
- **CLI quickstart** — the [Command line](#command-line) reference below.

## Usage

```ts
import { Engine, Element, loadProfile } from "kaleidl";
import { loadProfileFile } from "kaleidl/node";

// Node: read a profile file. In the browser: loadProfile(profileText).
// A profile says how your documents count (see the guide and examples).
const profile = loadProfileFile("iso_iec_label_style.yaml");

// An element carrying a `context` declares where a labeling scope
// starts; descendants inherit the nearest one.
const tree = new Element({
  type: "document", id: "doc", context: "DocumentContext",
  children: [
    new Element({
      type: "clause", id: "scope", context: "ClauseContext",
      children: [
        new Element({ type: "subclause", id: "general", context: "ClauseContext" }),
      ],
    }),
  ],
});

const labels = new Engine(profile).label(tree).result.labelsByElementId();
console.log(labels["scope"].value);     // => 1
console.log(labels["scope"].reference); // => Clause 1
console.log(labels["general"].value);   // => 1.1
```

After `label`, an edit to one subtree is `relabel(path, subtree)` —
`path` is the child-index path of the replaced element from the root —
which re-labels only what moved (kaleidl/kaleidl-rs#91):

```ts
const engine = new Engine(profile).label(tree);
engine.relabel([0, 0], new Element({ type: "subclause", id: "general", context: "ClauseContext" }));
engine.labels.get("general")?.value;    // the edited document's label
```

`value` is the label on the element; `reference` is how other elements
cite it. Nested sections chain through their parents (`1.1`, `A.1.2`, …),
and the label words switch language with a dictionary you pass to `Engine`.

Every label is a full record — `value`, `reference`, `hierarchical` (the
ancestor-chain path), `sequenceValue`, `position`, `labellerId` and
`anchor` — and the result prints the provenance behind each label
(kaleidl/kaleidl-rs#85):

```ts
const result = new Engine(profile).label(tree).result;

result.manifest()["scope"];
// { assignment: "1", reference: "Clause 1", hierarchical: "1",
//   sequence_value: "1", position: 1, labeller_id: "clause_labeller",
//   anchor: null }
result.manifestJson();        // the same map as pretty JSON, keyed by element
                              // id in document order — byte-identical to the
                              // core's `manifest` bin
labelManifest(labels["scope"]);  // one label's record
```

`result.manifest()` keys the entries by element id in document order
(the same entries and order as the Rust `manifest` bin, the Ruby CLI's
`kaleidl label --format manifest`, the Python `Result.manifest()` and
the wasm `manifest()`), so a reviewer, a validation tool or an audit log
can read why an element reads "Figure A.1": which labeller assigned it,
from which sequence, at which position, under which context path.

A runnable quickstart lives in [`examples/quickstart.mjs`](examples/quickstart.mjs).

The same worked documents are run against every runtime on every change —
the labels are identical across platforms.

## Profile validation

`loadProfile` and `loadLml` enforce the MN 112 "Validation" clause: a
realization is rejected at load for invalid syntax, a wrong or missing
`schema` or required key, duplicate instance names, unknown model types,
malformed or unresolved `{ref:}` references, YAML aliases or custom tags,
and repeated mapping keys. Failures throw `ParseError` for shape
rejections or `ResolutionError` for an undefined reference.

## Convention and flavor profile catalogues

The package ships two built-in profile catalogues, embedded verbatim
from `kaleidl-testsuite` (`data/conventions.json` and
`data/flavors.json`, generated into `src/conventions-data.ts` and
`src/flavors-data.ts`):

- the convention profile library (`kaleidl-conventions/1`, seven
  profiles: `ietf-rfc`, `ieee-sa`, `legal`, `patents`, `academic`,
  `book` and `markdown-docs`) — `conventions()` returns a frozen array of
  frozen `Convention` records (`{ id, title, description, lml, yaml }`)
  in catalogue order, and `convention(id)` looks one up (`undefined`
  when unknown);
- the Metanorma flavor profile corpus (`kaleidl-flavors/1`, 36 profiles
  in stable id order, `bipm` through `wmo`) — `flavors()` and
  `flavor(id)` likewise, as `Flavor` records with the same five fields.

```ts
import { convention, conventions, flavor, flavors } from "kaleidl";

conventions().map((entry) => entry.id); // the seven conventions, catalogue order
convention("ietf-rfc")?.lml;            // the profile's LML source
flavors().length;                       // 36
flavor("iso")?.yaml;                    // the profile's YAML realization
```

`CONVENTIONS_SCHEMA` and `FLAVORS_SCHEMA` carry the catalogue schema
tags; the embedded schema tags are validated at load. The records and
arrays are frozen, so callers cannot mutate the embedded catalogue. The
CLI's `profile list` and `init` commands read the same accessors.

## Command line

The package ships a `kaleidl` bin (`src/cli.ts` → `dist/cli.js`),
mirroring the Ruby gem's CLI:

```sh
kaleidl label [--catalog FILE] [--format json|text|manifest] [--compiled] PROFILE DOCUMENT
kaleidl label-report [--catalog FILE] [--compiled] [--format json|text] PROFILE DOCUMENT
kaleidl diff [--format text|json] OLD_PROFILE NEW_PROFILE DOCUMENT
kaleidl verify [--labels FILE] [--catalog FILE] [--format text|json] [--compiled] PROFILE DOCUMENT
kaleidl compile PROFILE [OUT]
kaleidl to-lml PROFILE
kaleidl init CONVENTION [--format lml|yaml] [--out FILE]
kaleidl init --flavor <id> [--format lml|yaml] [--out FILE]
kaleidl profile list [--conventions|--flavors] [--json]
kaleidl validate [--json] PROFILE...
kaleidl lint [--format text|json|sarif] PROFILE...
kaleidl lint-document [--format text|json|sarif] DOCUMENT
kaleidl mcp
kaleidl lsp [--stdio]
kaleidl version
```

A profile path ending in `.yaml` or `.yml` parses as YAML, anything
else as LML (modules resolve relative to the profile file); `--compiled`
reads the compiled form instead. A document is JSON in the testsuite
vectors' shape (`{ "root": … }` or the bare element). `label` prints
the labels keyed by element id (`--format json`), `id<TAB>value<TAB>reference`
lines (`text`) or the manifest (`manifest`, with `anchor`);
`label-report` labels the document error-tolerantly: a per-element
rendering failure is recorded in `errors` and that element is omitted
while the rest are still labeled. `--format json` (default) prints the
conformance report
`{ labels: { id: { assignment, reference } }, anchors: { id: anchor },
errors: [{ element, code, message }] }` as pretty JSON with a trailing
newline (`labels`/`anchors` in document order, `errors` in document/plan
order) — the exact shape of the testsuite's `label-report.json`;
`--format text` prints one labeled element per line
(`id<TAB>assignment<TAB>reference<TAB>anchor`, anchor empty when none),
then one error per line (`code<TAB>element<TAB>message`, element empty
when null). It exits 0 even when `errors` is non-empty; usage errors
exit 2 and profile/document load failures exit 1 like `label`; `diff`
labels the document under both profiles and prints every differing
`assignment`, `reference`, `hierarchical` and `anchor` field per element
id (`element<TAB>field<TAB>old<TAB>new`, or a `{ "changes": [...] }`
JSON object); `verify` checks the labels a document carries (inline
`label` / `kaleidl-assignment` / `kaleidl-reference` fields, or a
`--labels FILE` map) and exits 1 on any drift; `lint` prints each
finding per line, a `{path: [findings]}` JSON object with `--json`, or
a SARIF 2.1.0 log with `--sarif` (through `kaleidl/sarif`), and exits 1
on any `error` finding; `lint-document` runs the profile-free document
lint (missing and duplicate element ids, self targets, dangling
targets) and prints `code<TAB>severity<TAB>element<TAB>message` lines,
a JSON array, or SARIF.

`profile list` prints a profile catalogue: the convention profiles from
the `kaleidl-conventions/1` catalogue by default (or with
`--conventions`), or the Metanorma flavor profiles from the
`kaleidl-flavors/1` catalogue with `--flavors` (the same catalogues the
library exposes through `conventions()` / `flavors()`). Both catalogues
are synced from `kaleidl-testsuite` (`data/conventions.json` and
`data/flavors.json`; the latter is generated into
`src/flavors-data.ts` by `scripts/sync-flavors.mjs`, whose `--check`
gates `npm run build`). The listing is one
`id<TAB>title<TAB>description` line per profile — whitespace runs in
the multi-line flavor descriptions are collapsed to single spaces so
every entry stays on one line — or a JSON array of
`{id, title, description}` entries with `--json` (raw descriptions);
`--conventions` and `--flavors` are mutually exclusive. The seven
conventions are `ietf-rfc`, `ieee-sa`, `legal`, `patents`, `academic`,
`book` and `markdown-docs`; the 36 Metanorma flavors run from `bipm`
to `wmo` (`iso`, `iec`, `ieee`, `itu`, `jis`, `gb`, `oiml-cs`, ...).
`init CONVENTION` writes that convention's profile source to stdout —
LML by default, the YAML realization with `--format yaml` — or to
`--out FILE`; `init --flavor <id>` does the same for a Metanorma
flavor:

```sh
kaleidl init ietf-rfc --out ietf-rfc.lml
kaleidl init legal --format yaml --out legal.yaml
kaleidl init --flavor iso --out iso.lml
kaleidl init --flavor bipm --format yaml --out bipm.yaml
```

An unknown convention or flavor exits 2 with the valid ids, and `init`
takes either a convention argument or `--flavor`, not both.

## Anchors, document lint and error-tolerant labeling

A `Labeller` may declare an inline `anchor` template pattern
(kaleidl/kaleidl-rs#136), rendered after the local label with the same
placeholders (`%n`, `%pn`, `%h`, `%parent`, `%self`, `%target…`,
`{key}`). Anchors are unique per document: the first occurrence keeps
the base form, later collisions take `base-2`, `base-3`, …; an empty
rendering assigns no anchor. `Label.anchor` carries it,
`result.anchorsByElementId()` returns the `{id: anchor}` map, the
manifest emits `anchor` (null when absent), and `relabel` recomputes
anchors so it equals a fresh `label`:

```ts
result.anchorsByElementId();   // => { scope: "clause-1", ... }
```

`lintDocument(tree)` checks a content tree with no profile and returns
`DocumentFinding[]` (`missing_element_id` warning, `duplicate_element_id`
error, `self_target` error, `dangling_target` error) in depth-first
pre-order. `Engine#labelReport(tree)` returns `{ result, errors }`: a
render failure (a `%target` with no target, an unresolved target, a
cycle, `%target_h` on a target without a hierarchical label) is
recorded as a `LabelError` (`element`, `code`, `message`) and that
element is omitted from the result while the rest are still labeled; a
planning failure yields an empty result and the single planning error.
`labelErrorDiagnostics(errors)` and `documentLintDiagnostics(findings)`
map them to Precono diagnostics.

## MCP server

`kaleidl mcp` runs a Model Context Protocol server over stdio —
newline-delimited JSON-RPC 2.0 on stdin/stdout, with no SDK and no new
dependencies (kaleidl/kaleidl-ts#126):

```sh
npx -y kaleidl mcp
claude mcp add kaleidl -- npx -y kaleidl mcp
```

It answers `initialize`, `notifications/initialized`, `ping`,
`tools/list`, `tools/call`, `resources/list`, `resources/read`,
`resources/templates/list`, `prompts/list`, `prompts/get`,
`completion/complete` (and the modern `2026-07-28` era's
`server/discover`), and advertises twelve read-only tools
(`annotations: { readOnlyHint: true, idempotentHint: true,
openWorldHint: false }`), each with a `title` and a JSON Schema 2020-12
`outputSchema`. A successful `tools/call` result carries the payload
both in the text content item and as `structuredContent`; a tool error
keeps `isError: true` and the `CODE: message` text and carries no
`structuredContent`. The static catalogues are MCP resources
(`kaleidl://sequences`, `kaleidl://conventions`, `kaleidl://flavors`
and the per-id `kaleidl://conventions/{id}` / `kaleidl://flavors/{id}`
templates) and the four labeling tools also declare an MCP Apps view
(`ui://kaleidl/label-manifest.html`, a bundled self-contained HTML page
with a default-deny CSP that renders labels, manifest records, reports
and lint findings as tables; hosts supporting the MCP Apps extension
show it in place, others ignore it and keep the text and
`structuredContent` result — host support varies by client, see the
[MCP Apps client
matrix](https://modelcontextprotocol.io/extensions/client-matrix));
three worked prompts (`label-document`,
`validate-profile`, `choose-profile`) are available, and the
`completions` capability makes `completion/complete` suggest
prefix-filtered ids for the resource templates and prompt arguments.
Both protocol eras advertise the MCP Apps extension in
`capabilities.extensions` (`{ "io.modelcontextprotocol/ui": {} }`, the
2026-07-28 extensions framework); the `_meta.ui` tool metadata is static
and never gated on the client's capabilities. The hosted Streamable HTTP
endpoint (`POST /mcp` on the Worker) serves the same server and an
[SEP-2127 MCP Server Card](https://modelcontextprotocol.io/seps/2127-mcp-server-cards)
at `GET /mcp/server-card` ([docs/mcp.md](docs/mcp.md#server-card)).
The tools:

- `validate_profile` — load a profile from its source text and report
  `{ valid, instances?, errors: [{ code, message }] }` (an invalid
  profile is a successful result with `valid: false`);
- `lint_profile` — the profile lint findings;
- `label_document` — labels keyed by element id (`{ id: { assignment,
  reference } }`, the shape of `kaleidl label --format json`), with an
  optional host `labels` vocabulary;
- `format_lml` — the canonical LML realization `{ lml }`;
- `list_sequences` — the 34 built-in sequences with value previews;
- `explain_label` — one element's manifest record (`assignment`,
  `reference`, `hierarchical`, `sequence_value`, `position`,
  `labeller_id`, `anchor`), or a tool error when the element has no
  label;
- `lint_document` — the profile-free document lint findings
  (`{ findings: [{ code, severity, element, message }] }`, the shape of
  `kaleidl lint-document --format json`);
- `label_report` — the error-tolerant label report `{ labels, anchors,
  errors }` (`Engine#labelReport`, the shape of `kaleidl label-report`):
  per-element failures are reported in `errors` and the elements that
  rendered keep their labels;
- `list_conventions` / `get_convention` — the seven-convention profile
  library (`{ conventions: [{ id, title, description }] }`; `{ id,
  title, description, lml, yaml }`; an unknown id is a
  `KALEIDL_UNKNOWN_CONVENTION` tool error);
- `list_flavors` / `get_flavor` — the 36 Metanorma flavor profiles
  (`{ flavors: [{ id, title, description }] }`; `{ id, title,
  description, lml, yaml }`; an unknown id is a `KALEIDL_UNKNOWN_FLAVOR`
  tool error).

Profile input is the profile source text (`format: "lml"` by default,
`"yaml"` for a YAML realization); a document is the testsuite JSON
tree, as an object or a JSON string. Protocol failures are JSON-RPC
errors (-32700, -32600, -32601, -32602 — including an unknown resource
or prompt); a tool that fails at run time returns a successful result
with `isError: true` (and no `structuredContent`) and a text content
item `CODE: message`. See [docs/mcp.md](docs/mcp.md) for the protocol
notes, client configuration (Claude Desktop, Claude Code, generic stdio
client), the resources and prompts tables and the per-tool
request/response examples.

`kaleidl lsp [--stdio]` serves the LML language server over stdin/stdout
with `Content-Length`-framed JSON-RPC (only protocol frames go to
stdout; logs go to stderr) and exits on `shutdown` / `exit` (status 0
after `shutdown`, 1 otherwise). It carries the capabilities of the
editor server below; embedders can instead import `kaleidl/lsp` and
build their own transport over `createLspServer`.

## Diagnostics, channels and SARIF

Failures and lint findings are Precono `Diagnostic` values:
`diagnosticFor(error)` (also `error.diagnostic`),
`diagnosticForFinding(finding)` and `lintDiagnostics(findings)`;
document lint findings and label-report errors map through
`diagnosticForDocumentFinding` / `documentLintDiagnostics` and
`labelErrorDiagnostic` / `labelErrorDiagnostics` (carrying the element
id as `kaleidl.element`).
`PRECONO_PROFILE` / `preconoProfile()` declare the `kaleidl` profile
fragment — the `KALEIDL_*` codes (including the document lint codes
`KALEIDL_MISSING_ELEMENT_ID`, `KALEIDL_DUPLICATE_ELEMENT_ID`,
`KALEIDL_SELF_TARGET`, `KALEIDL_DANGLING_TARGET`), the
`kaleidl.instance` / `kaleidl.element` / `kaleidl.path`
extensions and the `kaleidl.profile` channel — with the data
classifications Precono schema 0.3.0 defines for them. Every diagnostic
and channel event carries a `classification` (a message carrying the
profile path, or emitted on `kaleidl.profile`, is `internal`; everything
else is `public`), and a lint diagnostic whose finding has a
machine-applicable remedy carries a Precono `Fix`: an
`unreachable_instance` deletes the instance through an abstract
`Location` symbol (no replacement text). Telemetry goes only to the
declared channels, through a handler installed with
`setChannelHandler` (a no-op `NullHandler` by default — nothing is
printed).

The SARIF 2.1.0 projection is the Precono SDK's `toSarif`, exposed from
`kaleidl/sarif` (ESM, like `kaleidl/wasm`: `precono` is ESM-only, so
the pure entry imports it for types only):

```ts
import { diagnosticFor, lint, lintDiagnostics, loadProfile } from "kaleidl";
import { diagnosticsSarif, lintSarif } from "kaleidl/sarif";

const profile = loadProfile(profileText);
const sarif = lintSarif(profile);          // lint(profile) + toSarif
const findings = lint(profile);
lintSarif(findings);                       // the same log from findings
diagnosticsSarif(lintDiagnostics(findings));
diagnosticsSarif([diagnosticFor(new ParseError("bad profile"))]);
```

## Markdown numbering with remark

`kaleidl/remark` (ESM-only) is a remark/unified plugin that numbers a
Markdown/MDX document from a profile — headings (`clause` / `subclause`
by depth), tables and any block carrying `data.kaleidlType` (figures,
formulas, listings, …). It needs no remark/unified dependency (plain
mdast transformer), prefixes each labeled heading with its assignment
label, attaches `data.kaleidl = { assignment, reference }` to every
labeled node, and rewrites `#id` links to the target's reference label:

```js
// astro.config.mjs (or any unified host's remarkPlugins)
import { defineConfig } from "astro/config";
import { readFileSync } from "node:fs";
import { remarkKaleidl } from "kaleidl/remark";

export default defineConfig({
  markdown: {
    remarkPlugins: [
      [
        remarkKaleidl,
        { profile: readFileSync("iso_iec_label_style.lml", "utf-8") },
      ],
    ],
  },
});
```

Options: `profile` (LML or YAML source), `labels` (host vocabulary),
`headingTypes` (depth 1..6 → element type; defaults `clause` /
`subclause`), `prefixHeadings`, `rewriteLinks` and `numberTables` (all
default `true`). Element ids come from `data.hProperties.id` /
`data.kaleidlId`, a slug of the heading text (collisions get `-2`, `-3`,
…), or `table-<n>` for tables. See [docs/remark.md](docs/remark.md).

## GitHub Action

`actions/verify` is a composite action that runs `kaleidl verify` on a
profile and document, lints the profile to SARIF 2.1.0 and optionally
uploads the log with `github/codeql-action/upload-sarif@v4`:

```yaml
- uses: kaleidl/kaleidl-ts/actions/verify@main
  with:
    profile: iso_iec_label_style.lml
    document: document.json
    labels: labels.json
    lint: "true"
    upload-sarif: "true"
    kaleidl-version: "0.1.37"
```

See [actions/verify/README.md](actions/verify/README.md) for the inputs,
the example workflow and the permissions SARIF upload needs.

## Pre-commit hook

`.pre-commit-hooks.yaml` publishes the `kaleidl-verify` hook
(`entry: npx --yes kaleidl verify`, `pass_filenames: false`,
`require_serial: true`); pass the profile and document as `args`:

```yaml
repos:
  - repo: https://github.com/kaleidl/kaleidl-ts
    rev: v0.1.37  # pin a released tag or a commit SHA
    hooks:
      - id: kaleidl-verify
        args: ["iso_iec_label_style.lml", "document.json"]
```

See [docs/pre-commit.md](docs/pre-commit.md) for the labels map form and
version pinning.

## The wasm core

`WasmCore` (from `kaleidl/wasm-core`) wraps the wasm core — the
kaleidl-rs conformance core compiled to WebAssembly (wasm-bindgen
`--target web`) — and returns the same `Result` of the same `Label`
records the pure engine does, for the profile source text (LML or YAML,
parsed by the core itself) and an `Element` tree
(kaleidl/kaleidl.github.io#115).

The wasm core is not a separate npm package: it ships inside this one,
as the `kaleidl/wasm` export (kaleidl/kaleidl-rs#79). The release
workflow builds it from kaleidl-rs at the pinned core revision into the
package's `wasm/` directory:

```ts
import init, * as pkg from "kaleidl/wasm";
import { WasmCore } from "kaleidl";

const core = await WasmCore.load({ init, ...pkg });
const result = core.label(profileText, tree, vocabulary);   // a Result
result.manifest();    // the full records, document order

// Compile once, label many (kaleidl/kaleidl-rs#92): the compiled text
// goes where the source does and the grammar is skipped.
const compiled = core.compileProfile(profileText);
const again = core.label(compiled, tree, vocabulary);

// Relabel a changed subtree in the core itself (kaleidl/kaleidl-rs#91):
// the session labels the tree once; relabel edits it in place and
// returns the Result of the edited document.
const session = core.session(profileText, tree, vocabulary);
const relabeled = session.relabel([1, 0], editedSubtree);

// The CLDR package from memory (kaleidl/kaleidl-rs#102): a browser has no
// filesystem, so the host registers the artifacts it fetched — the plural
// selectors then resolve in the core instead of falling back.
core.loadCldrData(manifestText, { "plural-rules.json": pluralRulesText });

// Document lint (kaleidl/kaleidl-rs#148): the same findings, in the same
// order, as the pure lintDocument — no profile needed.
const findings = core.lintDocument(tree);

// Error-tolerant labeling (kaleidl/kaleidl-rs#148): the conformance
// label-report.json shape — labels and anchors of the elements that
// rendered, plus per-element errors in document/plan order. The profile
// may be source (compiled first) or already compiled.
const report = core.labelReport(profileText, tree, vocabulary);
// report = { labels: { id: { assignment, reference } }, anchors, errors }

// In-memory LML modules (kaleidl/kaleidl-rs#154): an LML entry source
// whose `import "path"` directives resolve against the files map
// (keys relative to basePath, "." for the entry's directory).
const modulesCompiled = core.compileProfileWithImports(
  childLmlText,
  { "base.lml": baseLmlText },
  ".",
);
```

Each wrapper throws a `"this kaleidl-wasm package predates …"` error when
the loaded package predates its export.

The same compiled form exists in the pure engine:
`profileToCompiled(profile)` / `loadProfileCompiled(source)` write and
read the core's `kaleidl-profile-compiled/1` envelope — the bytes the
Rust core writes for the same profile.

A caller uses it where WebAssembly is available (the site playground
does) and falls back to the pure engine where it is not — the two
produce the same labels, which the `wasm-core` CI job asserts over the
vector sets and the testsuite's `wasm` fuzz row diffs. To build the
`kaleidl/wasm` export locally from a kaleidl-rs checkout:

```sh
cargo build --manifest-path wasm/Cargo.toml --release --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir ../kaleidl-ts/wasm \
  wasm/target/wasm32-unknown-unknown/release/kaleidl_wasm.wasm
KALEIDL_WASM_PKG=$PWD/wasm node --experimental-strip-types --import tsx test/wasm-core.test.ts
```

The wasm core is size-optimized (kaleidl/kaleidl-rs#128): the wasm
manifest declares a release profile (`opt-level = "z"`, `lto = true`,
`codegen-units = 1`, `panic = "abort"`, `strip = true`), both CI and the
release workflow pass the same settings as cargo env for the pinned
core, and both run pinned `wasm-opt -Oz` (binaryen `version_134.a`)
over the wasm-bindgen output. Measured on the 0.1.27 core (Rust 1.100.1
stable, wasm-bindgen crate 0.2.131, `wasm-bindgen --target web` output):

| build | raw bytes | `gzip -9` bytes |
| --- | ---: | ---: |
| default release profile | 5,049,383 | 1,476,114 |
| size profile | 2,921,936 | 942,769 |
| size profile + `wasm-opt -Oz` | 2,642,383 | 1,003,432 |

The size profile cuts the raw module by 42% and its gzip by 36%;
`wasm-opt -Oz` takes another 10% off the raw module (the optimized
layout compresses ~6% larger with gzip).

## Hosted API

`worker/` is a stateless Cloudflare Worker around the wasm core,
serving `https://api.kaleidl.org` (kaleidl/kaleidl-ts#127):

| Route | What |
| --- | --- |
| `GET /health` | `{ "status": "ok", "version": "<package version>" }` |
| `POST /label` | `{ "profile", "format"?, "files"?, "document", "labels"? }` → `{ "labels": { id: { assignment, reference, hierarchical } }, "manifest" }` |
| `POST /lint` | `{ "profile", "format"?, "files"? }` → `{ "findings": [...] }` |
| `POST /lint-document` | `{ "document" }` → `{ "findings": [ { "code", "severity", "element", "message" } ] }` |
| `POST /label-report` | `{ "profile", "format"?, "files"?, "document", "labels"? }` → `{ "labels", "anchors", "errors" }` |
| `POST /compile` | `{ "profile", "format"?, "files"? }` → the `kaleidl-profile-compiled/1` envelope |
| `POST /validate` | `{ "profile", "format"?, "files"? }` → `{ "valid", "instances"?, "error"? }` |
| `POST /sarif` | `{ "profile", "format"?, "files"? }` → SARIF 2.1.0 (`application/sarif+json`) |
| `GET /conventions`, `GET /conventions/<id>` | the built-in convention profile catalogue (summaries, or one full record) |
| `GET /flavors`, `GET /flavors/<id>` | the built-in Metanorma flavor profile catalogue (summaries, or one full record) |
| `POST /mcp`, `GET /mcp/server-card` | the MCP Streamable HTTP endpoint and its SEP-2127 Server Card (`application/mcp-server-card+json`) |
| `GET /openapi.json` | the OpenAPI 3.2 description (`worker/openapi.json`) |

`files` is an optional map of relative LML module paths to source text on
every profile-bearing route (the profile is then an LML entry source
compiled with `compileProfileWithImports`, base path `"."`; `format:
"yaml"` with `files` is a 400 `KALEIDL_INVALID_REQUEST`).

Every response carries `Access-Control-Allow-Origin: *`; `OPTIONS`
preflights answer 204; bodies are capped at 1 MiB. Failures use the
envelope `{ "error": { "code": "KALEIDL_*", "message": "..." } }` (400
invalid/parse, 413 oversized, 404/405 unknown route/method or unknown
catalogue id). See
[`worker/README.md`](worker/README.md) for local development
(`npx wrangler dev`), the wasm build the Worker imports, deployment
(`npx wrangler deploy`), and tests (`bash worker/test.sh`).

## Editor support

`editors/vscode/` is the VS Code extension (`kaleidl-lml`) for `.lml`
profiles:

- **Highlighting** — the TextMate grammar `syntaxes/lml.tmLanguage.json`:
  instance declarations (`instance Name < Type {`, `instance "Name" { isa
  Type;`, `LabelStyle "Name" {`), properties, `ref:(Name)` references,
  comments, the `definition { … }` prose block, numbers, and the `%n` /
  `%pn` / `%h` / `%parent` / `%self` and Fluent `{token}` placeholders in
  strings. The same grammar serves any editor built on TextMate grammars.
- **A language server** (`kaleidl/kaleidl-ts#73`, `server.js`; also the
  `kaleidl-lsp` bin, stdio) over the engine itself. Since
  `kaleidl/kaleidl-ts#124` the core and protocol session live in the
  package (`src/lsp-core.ts`, `src/lsp-server.ts`, exported as
  `kaleidl/lsp`), served standalone by `kaleidl lsp [--stdio]`;
  `editors/vscode/server.js` is a thin adapter onto the extension's
  `vscode-languageserver` connection:
  - *diagnostics* — the sealed parser's own position (`Parse failed at
    offset … (line L, column C)`) and the validators' typed errors,
    located at the instance they name;
  - *completion* — the declared instance names then the built-in
    sequences inside `ref:(…)`, the model types after `<` / `isa`, the
    keywords on an empty line;
  - *hover* — an instance's type and properties, a model type, a
    built-in sequence;
  - *document symbols* — every instance, its block as the range and its
    name selected;
  - *go to definition* — `ref:(Name)` to the instance's header;
  - *code actions* — quick fixes from the Precono `fix` on a lint
    diagnostic: an unreachable instance is deleted through the abstract
    `Location` symbol mapped to the instance's header block;
  - *formatting* — the canonical LML (`profileToLml`) when the document
    parses (a module document with `import` is left untouched);
  - *references and rename* — an instance name in its header, its
    `ref:(Name)` references and bare symbol references;
  - *semantic tokens* — headers, model types, keywords, properties,
    `%placeholder` / `{token}` tokens in strings, references, comments
    and numbers.

  `main.js` is the client. `npm test` in that directory tokenizes the
  vendored `.lml` profiles with vscode-textmate, exercises the core over
  the vectors, and drives the server over stdio; the CI `editors` job
  runs it against the built package, and the `VS Code extension`
  workflow packages the extension as a `.vsix` artifact
  (`@vscode/vsce`, never published to a marketplace).

- **A tree-sitter grammar** (`editors/tree-sitter-lml/`) for LML —
  the instance headers (typed positional, `instance Name < Type`,
  `isa` body statement, generic), `import`/`override` module syntax,
  properties, values (strings, numbers, booleans, `ref:(Name)`, symbols,
  lists, nested objects), `definition { … }` prose blocks and `//`
  comments, with `queries/highlights.scm`, `queries/locals.scm`, corpus
  tests and `npx --yes tree-sitter-cli generate`-produced `src/parser.c`
  committed. The `tree-sitter` workflow re-generates the parser, runs
  the corpus tests and parses every vendored profile. See
  [`editors/tree-sitter-lml/README.md`](editors/tree-sitter-lml/README.md)
  for Neovim, Helix, Zed and VS Code setup.

## Verifying releases

Every release is published through Trusted Publishing and is attested
and signed:

- **npm provenance**: the published package carries npm's registry provenance
  statement (`npm view kaleidl@<version> dist.attestations`).
- **Git tag and GitHub Release**: every release is tagged `v<version>` on the
  release commit, and its GitHub Release body is that version's `CHANGELOG.md`
  section (`gh release view v<version> --repo kaleidl/kaleidl-ts`).
- **GitHub artifact attestations**: the packed tarball and a CycloneDX SBOM
  carry build-provenance and SBOM attestations signed by GitHub Actions. Each
  release also attaches the tarball's attestation bundle, byte-for-byte from
  `gh attestation download`, as `kaleidl-<version>.intoto.jsonl`:

  ```sh
  gh release download v<version> --repo kaleidl/kaleidl-ts \
    -p 'kaleidl-<version>.tgz' -p 'kaleidl-<version>.intoto.jsonl'
  gh attestation verify kaleidl-<version>.tgz --repo kaleidl/kaleidl-ts
  gh attestation verify kaleidl-<version>.tgz --repo kaleidl/kaleidl-ts \
    --predicate-type https://cyclonedx.org/bom
  # offline, using the bundle attached to the release:
  gh attestation verify kaleidl-<version>.tgz --repo kaleidl/kaleidl-ts \
    --bundle kaleidl-<version>.intoto.jsonl
  ```

- **Signed checksums**: every release attaches the exact npm-published
  tarball (`kaleidl-<version>.tgz`), a `SHA256SUMS` manifest and its keyless
  Sigstore signature bundle (`SHA256SUMS.sigstore.json`). Download those three
  assets from the release page (or `gh release download v<version> --repo
  kaleidl/kaleidl-ts -p 'kaleidl-*.tgz' -p 'SHA256SUMS*'`), verify the
  signature, and check the tarball against the manifest and the npm registry's
  integrity value:

  ```sh
  cosign verify-blob SHA256SUMS \
    --bundle SHA256SUMS.sigstore.json \
    --certificate-identity-regexp '^https://github.com/kaleidl/kaleidl-ts/' \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com
  sha256sum -c SHA256SUMS
  npm view kaleidl@<version> dist.integrity
  printf 'sha512-%s\n' \
    "$(openssl dgst -sha512 -binary kaleidl-<version>.tgz | openssl base64 -A)"
  ```

  The signature is made by the `sign-release.yml` workflow through GitHub
  Actions' OIDC identity; there is no long-lived signing key.

## Links

- [Playground](https://www.kaleidl.org/playground) — try a profile in the browser
- [Performance](https://www.kaleidl.org/performance) — cross-runtime timings over the testsuite vectors
- [Explainable labels](https://www.kaleidl.org/labels/explained) — the provenance behind every label
- [Guide](https://www.kaleidl.org/guide) — write your first profile
- [Examples](https://github.com/kaleidl/kaleidl-testsuite) — shared profiles and worked documents

## License

MIT.
