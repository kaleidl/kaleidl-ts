---
name: kaleidl-labeling
description: Computes document labels, cross-reference strings, anchors and explainable label manifests from MN 112 (LADL) profiles, and validates, lints and explains profiles and document trees. Use when a task involves numbering or labeling clauses, annexes, figures, tables, notes, lists or equations; producing cross-reference strings; validating or linting an MN 112 (LADL) profile or a document tree; explaining why an element has a label; choosing a convention or Metanorma flavor profile; or generating a label manifest or anchors.
metadata:
  author: Ribose Inc.
  version: "0.1.34"
---

# Kaleidl labeling (MN 112 / LADL)

Kaleidl computes every clause, annex, figure, table, note, list and equation label
of a document from one declarative MN 112 profile, and reads back every label's
reference form, provenance and anchor. The `kaleidl` npm package ships the
TypeScript engine, the `kaleidl` CLI, the stdio MCP server (`kaleidl mcp`), the
`kaleidl/lsp` language server and the `kaleidl/remark` Markdown plugin. The same
profile gives the same labels in Ruby, Python, Rust and TypeScript.

## When to use

- Numbering or labeling a document's clauses, annexes, figures, tables, notes,
  examples, lists or equations from a profile.
- Generating assignment and reference strings for cross-references.
- Validating a profile (`kaleidl validate`), linting a profile (`kaleidl lint`)
  or a content tree (`kaleidl lint-document`).
- Explaining why an element has a label (manifest, sequence, position, labeller,
  anchor).
- Picking a starting profile from the built-in convention library (7 profiles) or
  the Metanorma flavor corpus (36 profiles), or converting a profile between LML
  and YAML.
- Producing an explainable label manifest, anchors, or an error-tolerant label
  report.

## When not to use

- Editing or converting document prose (AsciiDoc, Markdown, DOCX). Kaleidl labels
  profiles and JSON content trees; `kaleidl/remark` is a separate Markdown
  numbering plugin.
- Inventing a label scheme outside MN 112 (LADL): profiles are MN 112 instances,
  not free-form rules.
- Changing Kaleidl itself — for work on this repository see `AGENTS.md` in the
  repository root.

## Install

```sh
npm install kaleidl          # library, `kaleidl` CLI bin, MCP server
npx -y kaleidl profile list  # or run the CLI without installing
claude mcp add kaleidl -- npx -y kaleidl mcp   # register the stdio MCP server
```

Node 22 or newer. The MCP server is also reachable over stdio as
`npx -y kaleidl mcp` from any MCP client (Claude Desktop, generic stdio client);
see `docs/mcp.md` in the repository for client configuration.

## Quickstart (CLI)

```sh
# 1. Pick a starting profile.
npx -y kaleidl profile list            # 7 conventions: ietf-rfc, ieee-sa, legal, patents, academic, book, markdown-docs
npx -y kaleidl profile list --flavors  # 36 Metanorma flavors: bipm ... wmo (iso, iec, ieee, jis, gb, ...)
npx -y kaleidl init --flavor iso --out profile.lml

# 2. Write a content tree (testsuite vectors' shape: { "root": element } or the bare element).
cat > document.json <<'JSON'
{
  "root": {
    "type": "document",
    "id": "doc",
    "context": "DocumentContext",
    "children": [
      { "type": "clause", "id": "c1" },
      { "type": "clause", "id": "c2" }
    ]
  }
}
JSON

# 3. Validate the profile, label the tree, lint it.
npx -y kaleidl validate profile.lml
npx -y kaleidl label --format manifest profile.lml document.json
npx -y kaleidl label-report --format json profile.lml document.json
npx -y kaleidl lint-document --format json document.json
npx -y kaleidl lint --format sarif profile.lml
```

`kaleidl init` takes a convention id as a positional argument
(`kaleidl init ietf-rfc --out ietf-rfc.lml`) or a flavor id via `--flavor`
(`kaleidl init --flavor iso --out iso.lml`). `iso` is a flavor, not a convention:
`kaleidl init iso` exits 2 and names the valid convention ids.

## Commands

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

- `label --format json` (default) prints `{ "id": { "assignment", "reference" } }`;
  `--format text` prints `id<TAB>assignment<TAB>reference`; `--format manifest`
  prints the full records `{ "id": { "assignment", "reference", "hierarchical",
  "sequence_value", "position", "labeller_id", "anchor" } }`.
- `--catalog FILE` takes a JSON vocabulary map `{ "key": "Fluent pattern" }`
  merged over the default English vocabulary; `verify --labels FILE` takes a
  `{ "id": label }` map of the labels a document should carry (a string or an
  `{ "assignment", "reference" }` object).
- `label-report` is error-tolerant: per-element rendering failures land in
  `"errors"` while the elements that rendered keep their labels; it exits 0 even
  when `errors` is non-empty.
- `lint` exits 1 on any `error` severity finding; `verify` exits 1 on label
  drift; load failures exit 1 and usage errors exit 2.
- `compile` writes the `kaleidl-profile-compiled/1` JSON envelope; read it back
  with `--compiled` on `label`, `label-report` and `verify`.
- `to-lml PROFILE` prints the canonical LML realization (e.g. from a `.yaml`
  profile).

## MCP tools

`kaleidl mcp` runs a stateless, read-only Model Context Protocol server over
stdio (newline-delimited JSON-RPC 2.0). Common arguments: `profile` (profile
**source text**, LML by default or YAML with `format: "yaml"`), `document`
(the JSON content tree as an object or JSON string) and `labels` (vocabulary
map). The twelve tools:

- `validate_profile` — load a profile from source text; report `{ valid, instances, errors }`.
- `lint_profile` — profile lint findings (unreachable instances, contexts with no labeller, labellers without a template, duplicate labeller ids, sequences shadowing a built-in).
- `label_document` — label a content tree; `{ id: { assignment, reference } }`.
- `format_lml` — the canonical LML realization `{ lml }` of a profile.
- `list_sequences` — the built-in MN 112 sequences with name, model type and value previews.
- `explain_label` — one element's manifest record (assignment, reference, hierarchical, sequence_value, position, labeller_id, anchor).
- `lint_document` — profile-free document lint (missing/duplicate ids, self targets, dangling targets).
- `label_report` — error-tolerant labeling `{ labels, anchors, errors }`.
- `list_conventions` — the convention profile library `{ id, title, description }` entries.
- `get_convention` — one convention profile by id, with both `lml` and `yaml` sources.
- `list_flavors` — the Metanorma flavor profile corpus entries.
- `get_flavor` — one Metanorma flavor profile by id, with both `lml` and `yaml` sources.

Run `kaleidl mcp` and speak the protocol directly, or configure an MCP client
(`claude mcp add kaleidl -- npx -y kaleidl mcp`). An unknown id or missing
element is a tool error (`isError: true`, text `CODE: message`), not a protocol
error; `validate_profile` reports an invalid profile as a successful result with
`valid: false`.

## Library usage (TypeScript)

```ts
import { Engine, Element, lint, lintDocument } from "kaleidl";
import { loadProfile } from "kaleidl/node";

// loadProfile(path): .yaml/.yml parses the YAML realization, anything else
// parses LML (resolving `import` directives relative to the file).
const profile = await loadProfile("profile.lml");

// An element carrying `context` declares where a labeling scope starts;
// descendants inherit the nearest one.
const tree = new Element({
  type: "document",
  id: "doc",
  context: "DocumentContext",
  children: [
    new Element({ type: "clause", id: "c1" }),
    new Element({ type: "clause", id: "c2" }),
  ],
});

const result = new Engine(profile).label(tree).result;
const labels = result.labelsByElementId();
labels.c1.value;                  // "Clause 1"  — the assignment label
labels.c1.reference;              // "Clause 1"  — the reference form
result.manifest();                // full records incl. anchor, hierarchical, position, labeller_id
result.anchorsByElementId();      // { id: anchor }
lint(profile);                    // profile lint findings
lintDocument(tree);               // profile-free document lint findings

// Vocabulary overrides for {key} placeholders in templates:
new Engine(profile, { clause: "Article" }).label(tree).result.labelsByElementId().c1.value;
// => "Article 1"
```

In a browser, `loadProfile(yamlText)` from `kaleidl` loads a YAML realization
text (the package core is platform-free); `kaleidl/node` holds the file loaders
(`loadProfile(path)`, `loadLml(source)`, `loadLmlFile(path)`,
`loadProfileFile(path)` for YAML text). `profileToLml(profile)` returns the
canonical LML; `profileToCompiled(profile)` / `loadProfileCompiled(source)`
write and read the compiled envelope.

## Pitfalls

- **Profile format is detected by path or declared explicitly.** The CLI parses
  `.yaml`/`.yml` paths as the YAML realization and every other extension as LML.
  MCP tools default to `format: "lml"`: pass `format: "yaml"` for a YAML
  realization. A compiled profile is read with `--compiled` (CLI) or
  `loadProfileCompiled` — never passed as LML/YAML source.
- **`loadProfile` differs between entry points.** `kaleidl/node`'s
  `loadProfile(path)` loads a file and dispatches by extension;
  `kaleidl`'s `loadProfile(text)` parses YAML realization text.
  `loadProfileFile(path)` is sync and YAML-only.
- **Every labeled element needs an `id`.** Labels, the manifest, anchors and
  label reports are keyed by element id. Elements without an `id` get no entry
  and `lint-document` reports `missing_element_id`; duplicate ids are
  `duplicate_element_id`.
- **Contexts are inherited, not re-declared.** An element's `context` names a
  `LabelContext` instance; descendants inherit the nearest declaration, and
  declaring `context` on a child starts a new scope. A context that binds no
  labeller for the element type scopes without labeling. The `Element`
  constructor also accepts `labelContext` as an alias for `context`; document
  JSON uses `context`.
- **Vocabulary tokens are Fluent patterns.** Templates carry `{key}` tokens
  (e.g. `{clause} %n`); the host vocabulary merges over the default English
  vocabulary. CLI: `--catalog FILE` (JSON map); MCP: `labels`; library:
  `new Engine(profile, { key: "pattern" })`.
- **Anchors are not in `label --format json`.** Anchor templates live on the
  labeller; anchors are unique per document and collisions take `-2`, `-3`, ...
  Read them from `--format manifest`, `label-report`, `explain_label` or
  `result.anchorsByElementId()`.
- **Multi-file LML needs the CLI.** `import "base.lml"` resolves relative to the
  profile file in the CLI commands; MCP tools receive profile source text with
  no base directory, so an imported profile fails there with
  `KALEIDL_PARSE_ERROR`.
- **Targets must resolve.** `%target` placeholders read the element named by
  `target` (an element id in the same tree); a missing target, a self target or
  a dangling target is caught by `lint-document`, and per-element failures are
  collected in `label-report`'s `errors` instead of aborting.

## Verification

After wiring anything up, run the profile validation and a labeling pass and
check the output:

```sh
npx -y kaleidl validate profile.lml
# ok	profile.lml	73 instances

npx -y kaleidl label --format json profile.lml document.json
# {"c1":{"assignment":"Clause 1","reference":"Clause 1"},"c2":{"assignment":"Clause 2","reference":"Clause 2"}}

npx -y kaleidl lint-document --format json document.json
# []
```

`label` exits 0 and prints a label for every expected element id; `validate`
exits 0 with an instance count; `lint` exits 0 (exit 1 means an `error` finding);
`lint-document` reports no findings for a clean tree. If labels are missing,
confirm the profile and document formats (LML vs YAML) and that every element
carries an `id` in a context the profile labels.
