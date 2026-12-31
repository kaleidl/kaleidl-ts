# Kaleidl verify action

`actions/verify` is a composite GitHub Action that verifies a document's
labels against a Kaleidl profile, lints the profile to a SARIF 2.1.0 log,
and optionally uploads the log to GitHub code scanning.

It runs the published `kaleidl` CLI through `npx`, so a Node.js ≥ 22
toolchain (`actions/setup-node`) must be set up before the action.

## Inputs

| input | required | default | meaning |
| --- | --- | --- | --- |
| `profile` | yes | — | Path to the Kaleidl profile (LML or YAML). |
| `document` | yes | — | Path to the document JSON (testsuite vector shape, or a bare element, carrying its labels inline or via `labels`). |
| `labels` | no | `""` | Path to a `{id: label}` JSON map passed to `verify --labels FILE`. |
| `lint` | no | `"true"` | Run `lint --format sarif` on the profile. The step fails on any `error` finding; the SARIF log is still written. |
| `sarif-file` | no | `kaleidl.sarif` | Path the lint SARIF log is written to. |
| `upload-sarif` | no | `"false"` | Upload the SARIF log with `github/codeql-action/upload-sarif@v4`. |
| `kaleidl-version` | no | `latest` | The `kaleidl` version (or dist-tag) passed to `npx`; pin a released version in CI. |
| `args` | no | `""` | Extra arguments for `verify`, whitespace-separated (e.g. `--format json --catalog labels-fr.json`). |

Steps:

1. **Verify labels** — `npx --yes kaleidl@<version> verify [--labels FILE] [args] PROFILE DOCUMENT`.
   The step fails on any drift (the CLI exits 1).
2. **Lint profile** (when `lint` is `"true"`) —
   `npx --yes kaleidl@<version> lint --format sarif PROFILE > <sarif-file>`.
   The step fails on any `error` finding.
3. **Upload SARIF** (when `upload-sarif` is `"true"`) —
   `github/codeql-action/upload-sarif@v4` with `sarif_file: <sarif-file>`.
   It runs with `always()`, so a lint failure still uploads its findings.

## Example workflow

```yaml
name: verify labels

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read
  security-events: write   # required to upload SARIF to code scanning

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: "22"
      - uses: kaleidl/kaleidl-ts/actions/verify@main
        with:
          profile: iso_iec_label_style.lml
          document: document.json
          labels: labels.json
          lint: "true"
          sarif-file: kaleidl.sarif
          upload-sarif: "true"
          kaleidl-version: "0.1.28"
          args: "--format json"
```

Pin the action to a released tag or commit SHA (`uses:
kaleidl/kaleidl-ts/actions/verify@<ref>`) and pin `kaleidl-version` to a
released version so CI is reproducible.

### Permissions for SARIF upload

- `security-events: write` is required for `upload-sarif` (and
  `actions: read` for private repositories, per the CodeQL action's
  documentation).
- Code scanning does not accept uploads from workflows triggered by pull
  requests from forks (their token is read-only); on fork PRs the verify
  and lint steps still run, but `upload-sarif` will fail unless you
  guard it, e.g. `upload-sarif: ${{ github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository }}`.
- SARIF upload is available on public repositories, and on private
  repositories with GitHub Advanced Security enabled.

## Without the action

The same checks run from the CLI directly:

```sh
npx --yes kaleidl@0.1.28 verify --labels labels.json iso_iec_label_style.lml document.json
npx --yes kaleidl@0.1.28 lint --format sarif iso_iec_label_style.lml > kaleidl.sarif
```
