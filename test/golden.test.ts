/**
 * Golden vectors: every expected labels map under `vectors/expected/`
 * is discovered dynamically (kaleidl/kaleidl-ts#139), with its
 * profile, document and optional catalog resolved by the conformance
 * kit's path rules (kaleidl-testsuite `tools/conformance.py`
 * `_heuristic_metadata`), plus the conformance kit's explicit
 * registry entries for the vectors the heuristic cannot resolve.
 * The explicit edge tests follow the loop.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Engine, loadProfile, Element } from "../src/index.js";
// Wires the rhoella-cldr plural tables for the CLDR vector below and
// dispatches profile loading on the file extension (YAML or LML).
import { loadProfile as loadProfileFile } from "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");

function build(node: any): Element {
  return new Element({
    type: node.type,
    id: node.id,
    context: node.context,
    number: node.number,
    target: node.target,
    children: (node.children ?? []).map(build),
  });
}

interface VectorPaths {
  /** Profile source, relative to `vectors/`. */
  profile: string;
  /** Document tree, relative to `vectors/`. */
  document: string;
  /** Host catalog, relative to `vectors/` (optional). */
  labels?: string;
}

interface VectorSet extends VectorPaths {
  /** Expected labels map, relative to `vectors/expected`. */
  expected: string;
}

/** The paths the heuristic resolves; undefined when a rule finds none. */
type VectorCandidate = { profile?: string; document?: string; labels?: string };

/** `vectors/expected/<dir>/<base>-labels[-<lang>].json`. */
const LABELS_NAME = /^(?<base>.+)-labels(?:-(?<lang>[A-Za-z0-9]+))?$/;

/**
 * The conformance kit's registry entries for the vectors the heuristic
 * cannot resolve (kaleidl-testsuite `tools/conformance.py` `_registry`:
 * GOLDEN + EXTRA_VECTORS). A registered map takes precedence over the
 * path rules below.
 */
const REGISTERED: Record<string, VectorPaths> = {
  "golden-tree-labels.json": {
    profile: "profiles/iso_iec_label_style.yaml",
    document: "documents/golden-tree.json",
  },
  "multi-annex-tree-labels.json": {
    profile: "profiles/iso_iec_label_style.yaml",
    document: "documents/multi-annex-tree.json",
  },
  "list-levels-tree-labels.json": {
    profile: "profiles/iso_iec_label_style.yaml",
    document: "documents/list-levels-tree.json",
  },
  "directives-rules-tree-labels.json": {
    profile: "profiles/iso_iec_label_style.yaml",
    document: "documents/directives-rules-tree.json",
  },
  "explicit-number-tree-labels.json": {
    profile: "profiles/iso_iec_label_style.yaml",
    document: "documents/explicit-number-tree.json",
  },
  "vocab-tree-labels.json": {
    profile: "profiles/vocab-label-style.yaml",
    document: "documents/vocab-tree.json",
  },
  "vocab-tree-labels-fr.json": {
    profile: "profiles/vocab-label-style.yaml",
    document: "documents/vocab-tree.json",
    labels: "documents/labels-fr.json",
  },
  "mn112a-tree-labels.json": {
    profile: "profiles/mn112a-label-style.yaml",
    document: "documents/mn112a-tree.json",
  },
  "mn112a-tree-labels-fr.json": {
    profile: "profiles/mn112a-label-style.yaml",
    document: "documents/mn112a-tree.json",
    labels: "documents/labels-fr.json",
  },
  "sequences-tree-labels.json": {
    profile: "profiles/mn112-sequences.yaml",
    document: "documents/sequences-tree.json",
  },
  "zoo-tree-labels.json": {
    profile: "profiles/sequence_zoo_label_style.yaml",
    document: "documents/zoo-tree.json",
  },
  "gb-tree-labels.json": {
    profile: "profiles/gb_2020_label_style.yaml",
    document: "documents/gb-tree.json",
  },
  "gb-terms-tree-labels.json": {
    profile: "profiles/gb_2020_label_style.yaml",
    document: "documents/gb-terms-tree.json",
  },
  "jis-tree-labels.json": {
    profile: "profiles/jis_2019_label_style.yaml",
    document: "documents/jis-tree.json",
  },
  "ledger-financial-tree-labels.json": {
    profile: "profiles/chinese_ledger_financial_label_style.yaml",
    document: "documents/ledger-financial-tree.json",
  },
  "modules-tree-labels.json": {
    profile: "profiles/modules/child.lml",
    document: "documents/modules-tree.json",
  },
  "clause-prefixed-tree-labels.json": {
    profile: "profiles/iso_iec_clause_prefixed_label_style.yaml",
    document: "documents/clause-prefixed-tree.json",
  },
};

function firstFile(candidates: string[]): string | undefined {
  return candidates.find((candidate) => {
    try {
      return fs.statSync(path.join(VECTORS, candidate)).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * The conformance kit's path rules (`_heuristic_metadata`): an expected
 * `<dir>/<base>-labels[-<lang>].json` mirrors
 * `documents/<dir>/<base>-tree.json` (or `<base>.json`) and
 * `profiles/[<dir>/]<stem>_label_style.{yaml,lml}` with hyphens turned
 * into underscores; `-labels-<lang>` names `documents/[<dir>/]labels-<lang>.json`,
 * and a catalog run names `documents/[<dir>/]<doc-stem>-labels.json`.
 */
function heuristicMetadata(
  relParent: string,
  base: string,
  lang: string | undefined,
): VectorCandidate {
  const docStem = base.endsWith("-tree") ? base.slice(0, -"-tree".length) : base;
  const prefix = relParent === "" ? "" : `${relParent}/`;
  const document = firstFile([
    `documents/${prefix}${base}-tree.json`,
    `documents/${prefix}${base}.json`,
    `documents/${base}-tree.json`,
    `documents/${base}.json`,
  ]);
  const labels = lang
    ? firstFile([
        `documents/${prefix}labels-${lang}.json`,
        `documents/labels-${lang}.json`,
      ])
    : firstFile([
        `documents/${prefix}${docStem}-labels.json`,
        `documents/${docStem}-labels.json`,
        `documents/${prefix}${base}-labels.json`,
        `documents/${base}-labels.json`,
      ]);
  const stem = docStem.replaceAll("-", "_");
  const profile = firstFile([
    `profiles/${prefix}${stem}_label_style.yaml`,
    `profiles/${stem}_label_style.yaml`,
    `profiles/${prefix}${stem}.yaml`,
    `profiles/${stem}.yaml`,
    `profiles/${prefix}${stem}_label_style.lml`,
    `profiles/${stem}_label_style.lml`,
    `profiles/${prefix}${stem}.lml`,
    `profiles/${stem}.lml`,
  ]);
  return { profile, document, labels };
}

function expectedLabelsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...expectedLabelsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".json")) files.push(full);
  }
  return files;
}

function discoverVectorSets(): VectorSet[] {
  const expectedRoot = path.join(VECTORS, "expected");
  return expectedLabelsFiles(expectedRoot)
    .map((file) => path.relative(expectedRoot, file).split(path.sep).join("/"))
    // The conformance kit's glob: `expected/**/*-labels*.json`.
    .filter((rel) => path.basename(rel).includes("-labels"))
    .sort()
    .map((expected) => {
      const registered = REGISTERED[expected];
      if (registered !== undefined) return { expected, ...registered };
      const match = LABELS_NAME.exec(path.basename(expected, ".json"));
      if (match === null) {
        throw new Error(`cannot parse the expected map name vectors/expected/${expected}`);
      }
      const dir = path.posix.dirname(expected);
      const resolved = heuristicMetadata(
        dir === "." ? "" : dir,
        match.groups!.base,
        match.groups!.lang,
      );
      const { profile, document, labels } = resolved;
      if (profile === undefined || document === undefined) {
        throw new Error(
          `cannot resolve a profile and document for vectors/expected/${expected}`,
        );
      }
      return { expected, profile, document, labels };
    });
}

const VECTOR_SETS = discoverVectorSets();

for (const set of VECTOR_SETS) {
  test(`vector set: ${set.expected}`, async () => {
    const profile = await loadProfileFile(path.join(VECTORS, set.profile));
    const tree = build(
      JSON.parse(
        fs.readFileSync(path.join(VECTORS, set.document), "utf-8"),
      ).root,
    );
    const labels = set.labels
      ? JSON.parse(
          fs.readFileSync(path.join(VECTORS, set.labels), "utf-8"),
        )
      : undefined;
    const got: Record<string, any> = {};
    for (const [id, label] of new Engine(profile, labels).label(tree).labels) {
      got[id] = { assignment: label.value, reference: label.reference };
    }
    const want = JSON.parse(
      fs.readFileSync(path.join(VECTORS, "expected", set.expected), "utf-8"),
    );
    assert.deepStrictEqual(got, want);
  });
}

test("ISO reference rule: term word on first-level references only", () => {
  const profile = loadProfile(
    fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8"),
  );
  const tree = build(
    JSON.parse(
      fs.readFileSync(path.join(VECTORS, "documents", "golden-tree.json"), "utf-8"),
    ).root,
  );
  const labels = new Engine(profile).label(tree).labels;
  assert.strictEqual(labels.get("scope")?.reference, "Clause 1");
  assert.strictEqual(labels.get("general")?.reference, "1.1");
  assert.strictEqual(labels.get("annex_a_intro")?.reference, "Clause A.1");
});
