# Markdown numbering with `kaleidl/remark`

`kaleidl/remark` is a remark/unified plugin that numbers a Markdown or
MDX document from a Kaleidl profile: every heading, table and
`data.kaleidlType` block gets a label from the engine, headings are
prefixed with their assignment label, and `#id` links are rewritten to
the referenced element's reference label (so a link to `#scope` becomes
`Clause 1`).

The plugin has no dependency on remark or unified: it is a plain
transformer over mdast nodes (minimal structural types declared in
`src/remark.ts`), so any unified host — remark, rehype/MDX, Astro's
Markdown pipeline — can use it.

Like `kaleidl/sarif`, the `kaleidl/remark` subpath is **ESM-only**: the
LML realization parses through the Node parsanol runtime (`parsanol`,
synchronous wasm init), and the YAML realization loads through the pure
core. It runs in Node (build tools, Astro, MDX pipelines).

## Usage

`remarkKaleidl(options)` loads the profile once and returns the
transformer `(tree) => tree`:

```ts
import { readFileSync } from "node:fs";
import { remarkKaleidl } from "kaleidl/remark";

const profile = readFileSync("iso_iec_label_style.lml", "utf-8");
const transformer = remarkKaleidl({ profile });

const tree = transformer(mdastTree);   // mutates in place and returns the tree
```

### remark

```js
// remark.config.mjs
import { readFileSync } from "node:fs";
import { remarkKaleidl } from "kaleidl/remark";

export default {
  plugins: [
    [remarkKaleidl, { profile: readFileSync("iso_iec_label_style.lml", "utf-8") }],
  ],
};
```

### Astro

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import { readFileSync } from "node:fs";
import { remarkKaleidl } from "kaleidl/remark";

export default defineConfig({
  markdown: {
    remarkPlugins: [
      [
        remarkKaleidl,
        {
          profile: readFileSync("iso_iec_label_style.yaml", "utf-8"),
          // The host vocabulary for the profile's {key} tokens.
          labels: { clause: "Clause" },
        },
      ],
    ],
  },
});
```

With the ISO/IEC profile a document like

```md
# Scope

See [the requirements](#requirements).

## General

| a | b |
| - | - |

# Requirements
```

comes out of the transformer with:

- `# Scope` → heading text `1 Scope`, `data.kaleidl = { assignment: "1", reference: "Clause 1" }`;
- `## General` → `1.1 General`, `data.kaleidl = { assignment: "1.1", reference: "1.1" }`;
- the table → `data.kaleidl = { assignment: "Table 1", reference: "Table 1" }`;
- `# Requirements` → `2 Requirements`, `data.kaleidl = { assignment: "2", reference: "Clause 2" }`;
- the link → its text replaced by `Clause 2`.

## Options

| option | type | default | meaning |
| --- | --- | --- | --- |
| `profile` | `string` (required) | — | The LML or YAML profile source text. |
| `labels` | `Record<string, string>` | `{}` | The host vocabulary passed to the engine (`{key}` tokens in templates). |
| `headingTypes` | `Record<number, string>` | `{ 1: "clause", 2–6: "subclause" }` | mdast heading depth 1..6 → content element type. A heading's own `data.kaleidlType` overrides it. |
| `prefixHeadings` | `boolean` | `true` | Prefix each labeled heading's text with `"<assignment> "` (a text node is inserted at the start when the first child is not text). |
| `rewriteLinks` | `boolean` | `true` | Replace the children of every `link` node whose url is `#<id>` of a labeled element with a single text node carrying its `reference` label. Links to unknown or unlabeled ids are left untouched. |
| `numberTables` | `boolean` | `true` | Include mdast `table` nodes as `table` elements. |

## What is numbered

- **Headings** become elements of the type mapped from their depth
  (`clause` for depth 1, `subclause` for depths 2–6 by default), and
  nest under the nearest preceding heading of lower depth — Markdown
  outline rules, where a skipped level (`#` then `###`) is allowed.
- **Tables** (with `numberTables`, default true) become `table`
  elements.
- **Any non-inline node carrying `data.kaleidlType`** (a string) becomes
  an element of that type — figures, equations, listings, …:

  ```ts
  { type: "paragraph", data: { kaleidlType: "figure" }, children: [text("Architecture")] }
  ```

  A heading's `data.kaleidlType` overrides the depth mapping.

Tables and typed blocks attach to the nearest preceding heading (the
current clause), so a profile that nests table or figure labellers under
a clause numbers them within that clause.

### Element ids

The id of an element is:

1. the node's explicit id — `data.hProperties.id` or `data.kaleidlId`
   (reserved first, so generated ids never take an explicit one);
2. otherwise, for a heading or typed block, a slug of the node's text:
   lowercase, runs of non-alphanumerics → `-`, trimmed (an empty slug
   falls back to `<type>-<n>`);
3. otherwise, for a table, `table-<n>` — the table's document-order
   ordinal.

Colliding ids get `-2`, `-3`, … in document order (`introduction`,
`introduction-2`, `introduction-3`).

### Labels

Every labeled element's node gets
`data.kaleidl = { assignment, reference }` — the assignment form (what
the element carries) and the reference form (how other elements cite
it). A heading labeled in a document is prefixed with its assignment;
`#id` links are rewritten to the target's reference label.

The engine works over the MN 112 content tree the transformer builds:
a `document` root declares the profile's root context (the context
named `document`, or the first parentless context), and each element
declares the profile context named for its element type (a `clause`
heading declares the profile's `clause` context, opening the scope its
subclauses, tables and figures resolve within). A type with no named
context declares none and inherits its ancestors' context, exactly as a
host-built content tree does.

## Errors

A profile that does not parse throws `ParseError` from `remarkKaleidl`
(the profile loads once, when the factory is called). Documents with no
headings are handled gracefully: tables and typed blocks still number
from the document root, and an empty document is returned unchanged.
