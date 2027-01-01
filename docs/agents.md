# Agent surfaces

Everything an AI agent or coding assistant needs to discover, install and use
Kaleidl. The package is `kaleidl` on npm; the source repository is
[kaleidl/kaleidl-ts](https://github.com/kaleidl/kaleidl-ts).

| Surface | Where | Install / reach it |
| --- | --- | --- |
| Agent Skill | [`skills/kaleidl-labeling/SKILL.md`](../skills/kaleidl-labeling/SKILL.md) | `npx skills add kaleidl/kaleidl-ts` |
| Repository guide | [`AGENTS.md`](../AGENTS.md) | read in the repository root |
| MCP server (stdio) | `kaleidl mcp`, [`docs/mcp.md`](mcp.md) | `claude mcp add kaleidl -- npx -y kaleidl mcp` |
| MCP server (hosted) | Worker Streamable HTTP `/mcp` route — see [`docs/mcp.md`](mcp.md) | remote MCP client |
| MCP Server Card | `https://api.kaleidl.org/mcp/server-card` (SEP-2127, `application/mcp-server-card+json`) | agent discovery ([Discovery](#discovery)) |
| AI Catalog / API Catalog | `/.well-known/ai-catalog.json`, `/.well-known/api-catalog` | domain-level discovery ([Discovery](#discovery)) |
| MCP Registry manifest | [`server.json`](../server.json) | `io.github.kaleidl/kaleidl` on the MCP Registry |
| CLI and JSON output | `kaleidl` bin, [README](../README.md#command-line) | `npx -y kaleidl ...` |
| TypeScript library | `kaleidl`, `kaleidl/node`, ... | `npm install kaleidl` |

## Agent Skill

[`skills/kaleidl-labeling/SKILL.md`](../skills/kaleidl-labeling/SKILL.md) is an
Agent Skill in the open `SKILL.md` format (YAML frontmatter with `name:
kaleidl-labeling` and a third-person `description`, followed by the workflow).
It covers when to use Kaleidl, installing and running the CLI, the twelve MCP
tools, TypeScript library usage, pitfalls and a verification step.

The skill ships inside the npm package (`package.json` `files` includes
`skills`), so it is available locally after `npm install kaleidl`, and it can be
installed straight from the repository:

```sh
npx skills add kaleidl/kaleidl-ts
```

The frontmatter carries `metadata.author: Ribose Inc.` and a
`metadata.version` synced to `package.json`. CI validates the skill with the
Agent Skills reference validator:

```sh
npx -y skills-ref@0.1.5 validate skills/kaleidl-labeling
```

`test/agent-distribution.test.ts` pins the frontmatter, the version sync and
the npm tarball contents (`skills/kaleidl-labeling/SKILL.md` and `server.json`).

## AGENTS.md

[`AGENTS.md`](../AGENTS.md) is the repository guide for coding agents that
work on Kaleidl itself: layout (`src/`, `worker/`, `editors/`, `actions/`,
`examples/`, `vectors/`), build and test commands (`npm test`, `npm run build`,
`npm run pack-smoke`, `worker/test.sh`), and conventions (dual ESM/CJS
constraints, vendored vectors untouched, parity with kaleidl-rs through
kaleidl-testsuite, commit style, explicit staging, no AI attribution, pull
requests only).

## MCP server

`kaleidl mcp` runs a stateless, read-only Model Context Protocol server over
stdio — newline-delimited JSON-RPC 2.0, no SDK and no extra dependencies. It
advertises twelve tools: `validate_profile`, `lint_profile`, `label_document`,
`format_lml`, `list_sequences`, `explain_label`, `lint_document`,
`label_report`, `list_conventions`, `get_convention`, `list_flavors` and
`get_flavor`. Each tool declares a `title` and a JSON Schema 2020-12
`outputSchema`, and a successful `tools/call` result carries
`structuredContent` (the same JSON object as the backwards-compatible text
content item); a tool error keeps `isError: true` and its `CODE: message`
text and carries no `structuredContent`. It is dual-era: the modern
`2026-07-28` revision (`server/discover`, per-request `_meta`, `resultType`,
`ttlMs`/`cacheScope`) is served alongside the legacy initialize-based
revisions (`2025-11-25` and earlier). The capabilities also advertise
`completions: {}`: `completion/complete` suggests prefix-filtered values for
the resource templates and prompt arguments ([MCP completions](#mcp-completions)).
Both eras advertise the MCP Apps extension in `capabilities.extensions`:
`{ "io.modelcontextprotocol/ui": {} }` ([MCP Apps extension
negotiation](#mcp-apps-view)).

### MCP resources

The capabilities advertise `resources: { listChanged: false }`. The static
catalogues are served as `application/json` resources (the same JSON payloads
as the matching tools) and the bundled MCP App view as a
`text/html;profile=mcp-app` resource; `resources/templates/list` carries the
per-id profile templates, and an unknown resource is `-32602`.

| Resource | URI | Payload |
| --- | --- | --- |
| Built-in sequences | `kaleidl://sequences` | `{ sequences: [{ name, type, preview }] }` (`list_sequences`) |
| Convention profiles | `kaleidl://conventions` | `{ conventions: [{ id, title, description }] }` (`list_conventions`) |
| One convention profile | `kaleidl://conventions/{id}` | `{ id, title, description, lml, yaml }` (`get_convention`) |
| Metanorma flavor profiles | `kaleidl://flavors` | `{ flavors: [{ id, title, description }] }` (`list_flavors`) |
| One Metanorma flavor profile | `kaleidl://flavors/{id}` | `{ id, title, description, lml, yaml }` (`get_flavor`) |
| MCP App label view | `ui://kaleidl/label-manifest.html` | The bundled HTML view page (`text/html;profile=mcp-app`; `_meta.ui` default-deny CSP) |

The `{id}` variables of the two templates are completable: a
`completion/complete` `ref/resource` for `kaleidl://conventions/{id}`
suggests the seven convention ids and one for `kaleidl://flavors/{id}`
suggests the 36 flavor ids, prefix-filtered case-insensitively
([MCP completions](#mcp-completions)).

### MCP Apps view

`label_document`, `explain_label`, `lint_document` and `label_report` each
declare `_meta: { ui: { resourceUri: "ui://kaleidl/label-manifest.html" } }`
(the MCP Apps extension, 2026-01-26); every other tool carries no `_meta`.
Hosts that support the extension fetch the `ui://` resource and render it in
a sandboxed iframe, pushing the tool result to the view, which uses the
official `@modelcontextprotocol/ext-apps` `App` client and shows labels,
manifest records, reports and lint findings as a table (or the tool error
state). The resource is self-contained HTML — inlined script and styles,
default-deny `_meta.ui` CSP, no external origins — and is served over both
stdio and `POST /mcp`. The server advertises the extension in its
capabilities (`capabilities.extensions["io.modelcontextprotocol/ui"] = {}`,
both in `initialize` and in `server/discover`; the 2026-07-28 extensions
framework, SEP-1724); the tool list is static and never gated on the
client's capabilities. Hosts without MCP Apps support ignore `_meta.ui` and
show the unchanged text and `structuredContent` result; host support varies
by client (see the [client
matrix](https://modelcontextprotocol.io/extensions/client-matrix)). The
protocol notes and examples are in [docs/mcp.md](mcp.md#mcp-apps).

### MCP prompts

The capabilities advertise `prompts: { listChanged: false }`. Three worked
prompts return a single `user` message naming the task and the tools to call:

| Prompt | Arguments | Task |
| --- | --- | --- |
| `label-document` | `profile`, `document` (required) | Label a content tree with a profile (`label_document`, `explain_label`, `label_report`) |
| `validate-profile` | `profile` (required) | Validate a profile and report its errors and findings (`validate_profile`, `lint_profile`, `format_lml`) |
| `choose-profile` | `use_case` (required) | Pick the closest built-in convention or flavor profile for a use case (`list_conventions`, `list_flavors`, `get_convention`, `get_flavor`, `validate_profile`) |

Register it with Claude Code:

```sh
claude mcp add kaleidl -- npx -y kaleidl mcp
```

or in any MCP client's configuration (`command: "npx"`, `args: ["-y",
"kaleidl", "mcp"]`), or in a project's `.mcp.json`. The protocol notes, client
configuration and per-tool request/response examples are in
[docs/mcp.md](mcp.md).

### MCP completions

The capabilities advertise `completions: {}`. `completion/complete` takes a
`ref` (`ref/prompt` with a prompt `name`, or `ref/resource` with a resource
template `uri`) and an `argument` (`{ name, value }`), and returns
`{ completion: { values, total, hasMore } }` — prefix-filtered,
case-insensitively, in catalogue order (empty `value` lists every suggestion;
`values` is capped at 100). The enumerable arguments are the resource
templates' `id` (the seven convention ids and the 36 flavor ids) and
`choose-profile`'s `use_case` (the 43 built-in profile ids); every other
prompt argument (`label-document`'s `profile` and `document`,
`validate-profile`'s `profile`) is free text and answers `values: []`. An
unknown prompt, resource template or argument name is `-32602`. The 2026-07-28
result carries `resultType: "complete"` and `_meta` with no caching hints; the
legacy result is `{ completion }`. `docs/mcp.md` has the examples.

### Hosted endpoint

The Cloudflare Worker in `worker/` (serving `https://api.kaleidl.org`) exposes
a hosted Streamable HTTP `/mcp` route as its remote MCP endpoint; the route and
its request/response examples are documented in [docs/mcp.md](mcp.md). It
serves the same dual-era protocol, validating the `MCP-Protocol-Version`,
`Mcp-Method` and `Mcp-Name` headers on `2026-07-28` requests. The
Worker's REST API (`/label`, `/lint`, `/lint-document`, `/label-report`,
`/compile`, `/validate`, `/sarif`, `/conventions`, `/flavors`) is documented in
[`worker/README.md`](../worker/README.md) and its OpenAPI 3.2 description is
served at `/openapi.json`.

### Discovery

Agents find the hosted endpoint without prior configuration:

| Surface | URL | Format |
| --- | --- | --- |
| MCP Server Card | `https://api.kaleidl.org/mcp/server-card` | `application/mcp-server-card+json` — the SEP-2127 Server Card |
| AI Catalog | `/.well-known/ai-catalog.json` | `application/ai-catalog+json` — server card entries (`type: "application/mcp-server-card+json"`, `url`) |
| API Catalog | `/.well-known/api-catalog` | the RFC 9727 API Catalog linkset |

- **`GET /mcp/server-card`** is the reserved `<streamable-http-url>/server-card` location for `https://api.kaleidl.org/mcp`. The card is a static, pre-connection document: `$schema` (`https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json`), `name` (`io.github.kaleidl/kaleidl`), `version` (the package version), `title`, `description`, `websiteUrl`, `repository`, and one `remotes` entry — `{ "type": "streamable-http", "url": "https://api.kaleidl.org/mcp", "supportedProtocolVersions": ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"] }`. It never enumerates tools, resources or prompts. Its values agree with the running server: `version` is what `/health` and `serverInfo.version` report, and the remote's `supportedProtocolVersions` is the exact `supportedVersions` list `server/discover` returns. Responses carry `Cache-Control: public, max-age=3600`, a strong `ETag` (with `If-None-Match` → `304 Not Modified`) and the SEP-2127 CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET`, `Access-Control-Allow-Headers: Content-Type, If-None-Match`, `Access-Control-Expose-Headers: ETag`). It is served alongside the REST routes (no wasm core needed).
- **`/.well-known/ai-catalog.json`** is the domain's AI Catalog: an `application/ai-catalog+json` document listing servers, where the MCP Server Card entry has `type: "application/mcp-server-card+json"` and the card `url` (or the card inline as `data`). Clients fetch it to learn the Server Card URL, then retrieve the card with `Accept: application/mcp-server-card+json`.
- **`/.well-known/api-catalog`** is the RFC 9727 API Catalog linkset form of the same domain-level discovery surface.

The full Server Card JSON, headers and curl example are in
[docs/mcp.md](mcp.md#server-card).

### Registry manifest

[`server.json`](../server.json) is the MCP Registry manifest for the server:
server name `io.github.kaleidl/kaleidl`, the npm package `kaleidl` on stdio
(`runtimeHint: npx`, runtime argument `-y`, package argument `mcp`), and the
hosted Streamable HTTP endpoint as a `remotes` entry
(`{ "type": "streamable-http", "url": "https://api.kaleidl.org/mcp" }`). Its
`version` (and the package entry's `version`) is kept in sync with
`package.json`, and `server.json`'s `name` matches `mcpName` in `package.json`
as the registry's npm ownership verification requires. `test/agents.test.ts`
and `test/agent-distribution.test.ts` enforce the structure and the version
sync, and `server.json` ships in the npm tarball (`package.json` `files`
includes `server.json`). CI validates the manifest against the pinned MCP
Registry schema it declares
(`https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json`)
with `ajv-cli@5.0.0` (`ajv-formats@3.0.1` for its `uri` formats); the
equivalent local check is `mcp-publisher validate server.json`. The manifest is
published to the MCP Registry only after the matching npm version is live, by
the `publish-mcp` workflow (`.github/workflows/publish-mcp.yml`,
`workflow_dispatch`): GitHub Actions OIDC (`mcp-publisher login github-oidc`,
the organization-namespace authentication — no PAT), with `mcp-publisher`
pinned to `MCP_PUBLISHER_VERSION` and Sigstore-verified before it runs.

## CLI and JSON surfaces

The `kaleidl` CLI is built for scripts and agents as much as humans: every
command emits stable machine-readable output and uses exit codes to signal
results.

```sh
npx -y kaleidl profile list --json                    # [{ id, title, description }]
npx -y kaleidl validate --json profile.lml            # { path: { ok, instances } | { ok: false, error } }
npx -y kaleidl label --format json profile.lml document.json      # { id: { assignment, reference } }
npx -y kaleidl label --format manifest profile.lml document.json  # full provenance records
npx -y kaleidl label-report --format json profile.lml document.json # { labels, anchors, errors }
npx -y kaleidl lint --format json profile.lml         # { path: [findings] }
npx -y kaleidl lint --format sarif profile.lml        # SARIF 2.1.0
npx -y kaleidl lint-document --format json document.json  # [findings]
npx -y kaleidl lint-document --format sarif document.json # SARIF 2.1.0
npx -y kaleidl verify --format json profile.lml document.json # { ok, checked, drift }
npx -y kaleidl diff --format json old.lml new.lml document.json # { changes: [...] }
```

- `label`, `label-report` and `verify` exit 1 on profile/document load failures;
  `lint` exits 1 on any `error` severity finding; `verify` exits 1 on label
  drift; `label-report` exits 0 even when `errors` is non-empty (inspect the
  report); usage errors exit 2.
- `kaleidl compile PROFILE OUT` writes the `kaleidl-profile-compiled/1`
  envelope that `--compiled` reads back without the grammar.
- `kaleidl init` and `kaleidl profile list` provide the built-in convention (7)
  and Metanorma flavor (36) profile catalogues.

The full command reference is in [README.md](../README.md#command-line) and the
shortest task-oriented walkthrough is in the
[skill](../skills/kaleidl-labeling/SKILL.md).

## Library

```ts
import { Engine, Element } from "kaleidl";
import { loadProfile } from "kaleidl/node";

const profile = await loadProfile("profile.lml");
const tree = new Element({
  type: "document",
  id: "doc",
  context: "DocumentContext",
  children: [new Element({ type: "clause", id: "c1" })],
});
const result = new Engine(profile).label(tree).result;
result.labelsByElementId(); // { id: { value, reference, anchor, ... } }
result.manifest();          // full provenance records
```

`kaleidl` is the platform-free core (browser-safe); `kaleidl/node` holds the
file loaders; `kaleidl/remark` is a remark/unified Markdown numbering plugin;
`kaleidl/sarif` projects diagnostics to SARIF 2.1.0; `kaleidl/lsp` is the LML
language server; `kaleidl/wasm` is the wasm core.
