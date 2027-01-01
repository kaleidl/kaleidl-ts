# AGENTS.md

Repository guide for coding agents working in **kaleidl-ts**, the TypeScript
runtime of Kaleidl and its implementation of MN 112 (the published document
labeling specification, LADL). Read this file and `CONTRIBUTING.md` before
making changes.

## What this repository is

- A port, not a binding: the engine is written in TypeScript and kept in step
  with the Rust core.
- The **conformance reference is `kaleidl-rs`** (the Rust core). A change to
  labeling behavior lands there first, with the vectors that pin it, and flows
  out to the runtimes through `kaleidl-testsuite`. A label that differs from the
  core is a conformance failure, not a feature.
- The fleet shares one version number across the core crate and all runtimes.
- The package `kaleidl` is published to npm; it also ships a CLI (`kaleidl`), a
  stdio MCP server (`kaleidl mcp`), an LSP server (`kaleidl/lsp`), a remark
  plugin (`kaleidl/remark`), a SARIF projection (`kaleidl/sarif`) and the wasm
  core export (`kaleidl/wasm`).

## Layout

| Path | What lives there |
| --- | --- |
| `src/` | TypeScript sources: `index.ts` (platform-free core — Engine, Element, Profile, lint, catalogues), `node.ts` / `node-cjs.ts` / `node-loaders.ts` (file loaders), `cli.ts` / `cli-core.ts` (the `kaleidl` bin), `mcp.ts` (stdio MCP server, 12 read-only tools), `lsp.ts` / `lsp-core.ts` / `lsp-server.ts`, `lint.ts`, `sarif.ts` (ESM-only), `remark.ts` (ESM-only), `wasm-core.ts`, `lml.ts` + `lml-artifact.ts` (sealed parsanol grammar artifact), `lml-writer.ts`, `document.ts`, and the generated `*-data.ts` catalogue tables |
| `test/` | `node:test` suites run with tsx (`npm test`); `test/agents.test.ts` guards the agent distribution files |
| `vectors/` | Vendored snapshot from kaleidl-testsuite at `TESTSUITE_REF`: profiles, documents, expected maps — never hand-edit |
| `data/` | Catalogue snapshots from kaleidl-testsuite (`conventions.json`, `flavors.json`) |
| `scripts/` | Build, catalogue-sync and pack-smoke helpers |
| `worker/` | Cloudflare Worker API (`api.kaleidl.org`) over the wasm core; tests in `worker/test.sh` |
| `wasm/` | Built wasm core shipped as `kaleidl/wasm` (built from kaleidl-rs, not edited by hand) |
| `editors/` | VS Code extension (`editors/vscode/`) and tree-sitter grammar (`editors/tree-sitter-lml/`) |
| `actions/verify/` | Composite GitHub Action running `kaleidl verify` and SARIF lint |
| `examples/` | Runnable examples (`examples/quickstart.mjs`) |
| `docs/` | `mcp.md`, `remark.md`, `pre-commit.md`, `agents.md` (agent surfaces) |
| `skills/kaleidl-labeling/SKILL.md` | Agent Skill shipped in the npm package (`files` includes `skills`) |
| `server.json` | MCP Registry manifest for the npm stdio server; `version` is kept in sync with `package.json` |

## Build and test

Node 22 or newer.

```sh
npm ci
npm test            # node:test suites over src/ and vectors/
npm run build       # data sync --check, dual ESM/CJS + .d.ts, artifact-seal check
npm run pack-smoke  # build, pack the tarball, install in a scratch dir, smoke the entries and the bin
bash worker/test.sh # hosted API worker tests (no wrangler, no network)
```

Extra checks: `cd editors/vscode && npm test` (TextMate tokenization and the
language server); the tree-sitter grammar tests live in `editors/tree-sitter-lml/`
and run in the `tree-sitter` workflow.

- `npm test` runs every `test/*.test.ts` with
  `node --experimental-strip-types --import tsx`.
- `npm run build` runs `scripts/sync-builtins.mjs --check`,
  `sync-conventions.mjs --check`, `sync-flavors.mjs --check`, then compiles
  `tsconfig.esm.json` and `tsconfig.cjs.json`, runs `scripts/finalize-cjs.mjs`
  and verifies the parsanol artifact seal (`scripts/check-artifact.mjs`).
- `npm run pack-smoke` is the gate before any publish: the release workflow
  publishes whatever this tree packs.

## Conventions

### Module system and exports

- The package builds **dual ESM/CJS plus `.d.ts`**; `package.json` `exports` is
  the public contract — keep `types`, `import` and `require` entries in step.
- **CJS-safe modules must not use `import.meta` or top-level `await`.** That
  covers the core (`src/index.ts`), `cli-core.ts`, `mcp.ts`, `lsp-core.ts`,
  `document.ts` and the CJS twins; bare-specifier resolution is injected through
  `createRequire` / the real `require` (see `node.ts`, `node-cjs.ts`,
  `node-loaders.ts`).
- `precono` is ESM-only, so `sarif.ts` and `wasm-core.ts` (and `remark.ts`) are
  ESM-only in `exports`; `cli-core.ts` imports `sarif.ts` lazily only for
  `lint --format sarif`.
- `src/index.ts` stays **platform-free** (no Node builtins) so the browser
  engine and the site's vendored copies keep working. File-system loaders live
  in `src/node.ts` / `src/node-loaders.ts`.

### Vendored and generated files — never hand-edit

- `vectors/` is a vendored snapshot of kaleidl-testsuite at `TESTSUITE_REF`
  (in `.github/workflows/ci.yml`); CI diffs it against that tag. Re-vendor from
  the testsuite and bump the pin deliberately.
- `src/lml-artifact.ts` is the sealed parsanol grammar artifact, vendored from
  parsanol/grammars; re-vendor on a re-seal, never edit it.
- `data/conventions.json`, `data/flavors.json` and the generated
  `src/conventions-data.ts`, `src/flavors-data.ts`, `src/builtins-data.ts` are
  regenerated with `scripts/sync-*.mjs` (`npm run sync-builtins`,
  `sync-conventions`, `sync-flavors`); `npm run build` fails if they drift.
- `wasm/` is built from kaleidl-rs, and kaleidl/kaleidl.github.io vendors
  `src/index.ts`, `src/lml.ts`, `src/lml-artifact.ts` and `src/lml-writer.ts` —
  changes there need a re-vendor in the site repository.

### Conformance and parity

- Labeling behavior follows `kaleidl-rs` (the conformance core) through
  `kaleidl-testsuite`; the suite asserts exact parity across every vector set
  (`test/golden.test.ts`, `test/parity.test.ts`, ...). Do not "fix" a label here
  to disagree with the core.
- The MCP tool list is defined once in `src/mcp.ts` (`MCP_TOOLS`) and mirrored
  in `docs/mcp.md`, `README.md` and `skills/kaleidl-labeling/SKILL.md`;
  `test/agents.test.ts` asserts the skill's tool list matches `MCP_TOOLS`.
  The resource catalogue (`MCP_RESOURCES`, `MCP_RESOURCE_TEMPLATES`) and
  prompt library (`MCP_PROMPTS`) live beside it in `src/mcp-tools.ts` and are
  mirrored in `docs/mcp.md` and `docs/agents.md`; `MCP_TOOLS` carries each
  tool's `title`, `outputSchema` and annotations.

### Version sync

- The fleet uses one version number; the maintainer sets it and bumps
  `package.json`, `package-lock.json` and the changelog together in a PR.
  `server.json` (the MCP Registry manifest, both the top-level `version` and the
  package entry's `version`) moves in the same PR; `test/agents.test.ts`
  enforces the sync. Never pick a version number unasked.
- `server.json`'s `name` must equal `mcpName` in `package.json` — the MCP
  Registry verifies npm package ownership through it.
- Publishing goes through the `release` workflow (`workflow_dispatch`), which
  publishes the npm package, attests the tarball and SBOM, then tags the
  release commit `v<version>` and creates the GitHub Release from the
  version's `CHANGELOG.md` section. The `publish-mcp` workflow
  (`workflow_dispatch`, after the npm version is live) publishes to the MCP
  Registry (GitHub OIDC); the tag and release use `GITHUB_TOKEN`, so their
  events do not chain-trigger other workflows — dispatch `publish-mcp` and
  `sbom` separately. `release-notes.yml` (`workflow_dispatch`, input `tag`)
  backfills the GitHub Release for an existing tag from its `CHANGELOG.md`
  section and publishes nothing. Never publish by hand.

### Commits and pull requests

- Commit style: imperative subject with a type prefix (`feat:`, `fix:`,
  `docs:`, `chore:`, `release:`) and the issue reference as
  `kaleidl/kaleidl-ts#NNN`, e.g. `docs: document the agent surfaces
  (kaleidl/kaleidl-ts#153)`. Match `git log --oneline` precedent.
- **No AI attribution.** Commits carry the human author only: no
  `Co-authored-by:` trailers for tools or agents, no "Generated with ..."
  footers, no invented bot identities.
- **Stage explicitly.** Always `git add <explicit paths>`; never `git add -A`,
  `git add .` or `git add -u`. Check `git diff --cached --name-only` before
  committing and make sure no `.claude/` path, worktree or local note is staged.
- **Pull requests only.** Never commit to `main`, never push to `main`, never
  push tags, never merge a PR. Branch from `main`, push the branch, open a PR.
  CI must be green before merge.
- Never delete source files you did not create; flag them instead.

### Dependencies

- Keep the dependency surface small: `js-yaml`, `parsanol`, `precono`,
  `rhoella`, `rhoella-cldr` at runtime; `tsx`, `typescript`, `@types/node` for
  development. The MCP server and CLI use no SDK and no extra dependencies.
  Do not add a dependency unless the task requires it.

## Where to change what

- **Labeling behavior** — in kaleidl-rs first; port here only when the vectors
  move.
- **CLI commands/flags** — `src/cli-core.ts` (`USAGE` and the command function);
  tests in `test/cli.test.ts`; update `README.md` "Command line" and
  `skills/kaleidl-labeling/SKILL.md`.
- **MCP tools** — `src/mcp.ts` (`MCP_TOOLS` and `callTool`),
  `test/mcp.test.ts`, `docs/mcp.md`, README "MCP server", and the skill's tool
  list.
- **Agent surfaces** — `skills/kaleidl-labeling/SKILL.md`, `AGENTS.md`,
  `server.json`, `docs/agents.md`, README "For AI agents",
  `test/agents.test.ts`.
- **Hosted Worker** — `worker/src/`, `worker/openapi.json`, `worker/README.md`,
  `worker/test/api.test.ts`.
- **Public library API** — `src/index.ts` (or the dedicated module re-exported
  from it), `test/exports.test.ts`, `README.md`.

## Skills

When a task is about writing profiles or labeling documents (rather than
changing Kaleidl itself), use the Agent Skill in
[`skills/kaleidl-labeling/SKILL.md`](skills/kaleidl-labeling/SKILL.md).
