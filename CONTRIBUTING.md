# Contributing to kaleidl-ts

This package is the TypeScript runtime: a browser-pure engine core plus a
Node-only file loader (`kaleidl/node`). It is a port, not a binding — the
engine is written in TypeScript and kept in step with the Rust core.

## Where behavior changes start

The conformance reference is the Rust core,
[kaleidl-rs](https://github.com/kaleidl/kaleidl-rs): a change to labeling
behavior lands there first, with the vectors that pin it, and then flows
out to the runtimes. This repository carries the port itself, so a change
here follows the core rather than leading it — a label that differs from
the core is a conformance failure, not a feature. `src/lml-artifact.ts` is
the sealed parsanol grammar artifact, vendored from parsanol/grammars:
re-vendor it on a re-seal and never edit it.

## Development

Node 22 or newer:

```sh
npm ci
npm test            # golden, lml, parity, deep-api and explicit-number tests
npm run build       # dual ESM/CJS + .d.ts, verifies the artifact seal
npm run pack-smoke  # pack the tarball, smoke-test require() and import()
```

The pack smoke test is the gate before any publish: the release workflow
publishes whatever this tree packs.

## Releases

The fleet shares one version number across the core crate and the
runtimes; the maintainer sets the number and bumps the manifest in a PR
(`package.json` and `package-lock.json` here) together with the changelog
entry and `server.json` (the MCP Registry manifest: its top-level
`version` and the npm package entry's `version`, kept equal to
`package.json` and checked by `test/agents.test.ts`). Publishing goes
through the `release` workflow (`workflow_dispatch`), which publishes the
manifest version to npm via Trusted Publishing, attests the tarball and
SBOM, then creates the annotated tag `v<version>` on the release commit
and the GitHub Release carrying that version's `CHANGELOG.md` section.
The tag and release are made with the workflow's `GITHUB_TOKEN`, whose
events do not chain-trigger other workflows: the matching `server.json`
is published to the MCP Registry by dispatching `publish-mcp` separately
only after that npm version is live (and `sbom` likewise, if wanted).
For a tag that exists without a release, dispatch `release-notes`
(`workflow_dispatch`, input `tag`) to create its GitHub Release from the
tag's `CHANGELOG.md` section — it publishes nothing and does not fire the
`on: release` workflows. Never publish by hand and never pick a version
number unasked.

## Shared examples

Profiles and worked documents live in
[kaleidl-testsuite](https://github.com/kaleidl/kaleidl-testsuite),
published as `v`-prefixed tags. `vectors/` here is a vendored snapshot at
one pinned tag, and CI diffs it against that tag (`TESTSUITE_REF` in
`.github/workflows/ci.yml`) before running the suite. Never hand-edit it —
re-vendor from the testsuite and bump the pin deliberately. The flow runs
one way: the core's bins generate and verify the maps, the testsuite
publishes the snapshot, this repository vendors it. See the
[testsuite README](https://github.com/kaleidl/kaleidl-testsuite#sync).

## Docs

The guide and the playground live on
[www.kaleidl.org](https://www.kaleidl.org), whose repository
(kaleidl/kaleidl.github.io) vendors this package's `src/index.ts`,
`src/lml.ts` and `src/lml-artifact.ts` for the in-browser engine. A change
to those three files needs a re-vendor there; do not edit the copies in
the site.

## Pull requests

- Every change arrives as a pull request; nothing lands on `main` by
  direct commit.
- CI must be green before merge.
- Keep a pull request to one concern.
- Commits carry their human author only — no tool attribution trailers.

## Code of Conduct

Participation in this project is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).
Report unacceptable behavior to open.source@ribose.com.

## Issues and discussions

Use the issue templates for bug reports, feature requests and
conformance-vector proposals. Questions and ideas are welcome in
[Discussions](https://github.com/kaleidl/kaleidl-ts/discussions).
