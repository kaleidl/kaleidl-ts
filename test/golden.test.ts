import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { Engine, loadProfile, Element } from "../src/index.js";
// Wires the rhoella-cldr plural tables for the CLDR vector below.
import "../src/node.js";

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

const VECTOR_SETS = [
  { profile: "iso_iec_label_style.yaml", document: "golden-tree.json", expected: "golden-tree-labels.json" },
  { profile: "iso_iec_label_style.yaml", document: "multi-annex-tree.json", expected: "multi-annex-tree-labels.json" },
  { profile: "iso_iec_label_style.yaml", document: "list-levels-tree.json", expected: "list-levels-tree-labels.json" },
  { profile: "iso_iec_label_style.yaml", document: "directives-rules-tree.json", expected: "directives-rules-tree-labels.json" },
  { profile: "iso_iec_label_style.yaml", document: "explicit-number-tree.json", expected: "explicit-number-tree-labels.json" },
  { profile: "vocab-label-style.yaml", document: "vocab-tree.json", expected: "vocab-tree-labels.json" },
  {
    profile: "vocab-label-style.yaml",
    document: "vocab-tree.json",
    expected: "vocab-tree-labels-fr.json",
    labels: "labels-fr.json",
  },
  { profile: "mn112a-label-style.yaml", document: "mn112a-tree.json", expected: "mn112a-tree-labels.json" },
  {
    profile: "mn112a-label-style.yaml",
    document: "mn112a-tree.json",
    expected: "mn112a-tree-labels-fr.json",
    labels: "labels-fr.json",
  },
  { profile: "mn112-sequences.yaml", document: "sequences-tree.json", expected: "sequences-tree-labels.json" },
  { profile: "sequence_zoo_label_style.yaml", document: "zoo-tree.json", expected: "zoo-tree-labels.json" },
  { profile: "gb_2020_label_style.yaml", document: "gb-tree.json", expected: "gb-tree-labels.json" },
  { profile: "gb_2020_label_style.yaml", document: "gb-terms-tree.json", expected: "gb-terms-tree-labels.json" },
  { profile: "jis_2019_label_style.yaml", document: "jis-tree.json", expected: "jis-tree-labels.json" },
  { profile: "numerals_2_label_style.yaml", document: "numerals-2-tree.json", expected: "numerals-2-tree-labels.json" },
  { profile: "chinese_ledger_financial_label_style.yaml", document: "ledger-financial-tree.json", expected: "ledger-financial-tree-labels.json" },
  {
    profile: "i18n_sota_label_style.yaml",
    document: "i18n-sota-tree.json",
    expected: "i18n-sota-tree-labels.json",
    labels: "i18n-sota-labels.json",
  },
  {
    profile: "cldr_plurals_label_style.yaml",
    document: "cldr-plurals-tree.json",
    expected: "cldr-plurals-tree-labels.json",
    labels: "cldr-plurals-labels.json",
  },
  { profile: "mixed_join_label_style.yaml", document: "mixed-join-tree.json", expected: "mixed-join-tree-labels.json" },
  { profile: "parent_separator_label_style.yaml", document: "parent-separator-tree.json", expected: "parent-separator-tree-labels.json" },
  { profile: "anchors_label_style.yaml", document: "anchors-tree.json", expected: "anchors-tree-labels.json" },
  { profile: "ietf_rfc_label_style.yaml", document: "conventions/ietf-rfc-tree.json", expected: "conventions/ietf-rfc-labels.json" },
  { profile: "ieee_sa_label_style.yaml", document: "conventions/ieee-sa-tree.json", expected: "conventions/ieee-sa-labels.json" },
  { profile: "legal_label_style.yaml", document: "conventions/legal-tree.json", expected: "conventions/legal-labels.json" },
  { profile: "patents_label_style.yaml", document: "conventions/patents-tree.json", expected: "conventions/patents-labels.json" },
  { profile: "academic_label_style.yaml", document: "conventions/academic-tree.json", expected: "conventions/academic-labels.json" },
  { profile: "book_label_style.yaml", document: "conventions/book-tree.json", expected: "conventions/book-labels.json" },
  { profile: "markdown_docs_label_style.yaml", document: "conventions/markdown-docs-tree.json", expected: "conventions/markdown-docs-labels.json" },
];

for (const set of VECTOR_SETS) {
  test(`vector set: ${set.expected}`, () => {
    const profile = loadProfile(
      fs.readFileSync(path.join(VECTORS, "profiles", set.profile), "utf-8"),
    );
    const tree = build(
      JSON.parse(
        fs.readFileSync(path.join(VECTORS, "documents", set.document), "utf-8"),
      ).root,
    );
    const labels = set.labels
      ? JSON.parse(
          fs.readFileSync(path.join(VECTORS, "documents", set.labels), "utf-8"),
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
