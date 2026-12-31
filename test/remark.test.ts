/**
 * `kaleidl/remark` (kaleidl/kaleidl-ts#125): the Markdown/MDX numbering
 * plugin over hand-built mdast trees and the ISO profile's YAML and LML
 * realizations — heading numbering and nesting, explicit and slug ids,
 * slug collisions, tables, `data.kaleidlType` blocks, `data.kaleidl`
 * attachment, link rewriting and the option switches.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { ParseError } from "../src/index.js";
import {
  remarkKaleidl,
  type MdastNode,
  type RemarkKaleidlOptions,
} from "../src/remark.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const PROFILE_YAML = fs.readFileSync(
  path.join(ROOT, "vectors", "profiles", "iso_iec_label_style.yaml"),
  "utf-8",
);
const PROFILE_LML = fs.readFileSync(
  path.join(ROOT, "vectors", "profiles", "iso_iec_label_style.lml"),
  "utf-8",
);
const MN112A_YAML = fs.readFileSync(
  path.join(ROOT, "vectors", "profiles", "mn112a-label-style.yaml"),
  "utf-8",
);

type Data = MdastNode["data"];

function text(value: string): MdastNode {
  return { type: "text", value };
}

function heading(depth: number, value: string, data?: Data): MdastNode {
  return {
    type: "heading",
    depth,
    children: value === "" ? [] : [text(value)],
    ...(data === undefined ? {} : { data }),
  };
}

function paragraph(value: string, data?: Data): MdastNode {
  return {
    type: "paragraph",
    children: [text(value)],
    ...(data === undefined ? {} : { data }),
  };
}

function table(data?: Data): MdastNode {
  return {
    type: "table",
    children: [
      {
        type: "tableRow",
        children: [
          { type: "tableCell", children: [text("cell")] },
        ],
      },
    ],
    ...(data === undefined ? {} : { data }),
  };
}

function link(url: string, value: string): MdastNode {
  return { type: "link", url, children: [text(value)] };
}

function root(...children: MdastNode[]): MdastNode {
  return { type: "root", children };
}

function run(tree: MdastNode, options: RemarkKaleidlOptions): MdastNode {
  return remarkKaleidl(options)(tree);
}

function headingValue(node: MdastNode): string | undefined {
  const first = node.children?.[0];
  return first?.type === "text" ? first.value : undefined;
}

function linkText(node: MdastNode): string | undefined {
  const children = node.children ?? [];
  return children.length === 1 && children[0].type === "text"
    ? children[0].value
    : undefined;
}

test("headings are numbered and nested by outline depth (a skipped level is allowed)", () => {
  const tree = root(
    heading(1, "Scope"),
    heading(2, "General"),
    heading(2, "Details"),
    heading(1, "Requirements"),
    heading(3, "Deep"),
    heading(2, "Implementation"),
  );
  run(tree, { profile: PROFILE_YAML });
  const [scope, general, details, requirements, deep, implementation] = tree.children!;
  assert.equal(headingValue(scope), "1 Scope");
  assert.deepEqual(scope.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.equal(headingValue(general), "1.1 General");
  assert.deepEqual(general.data?.kaleidl, { assignment: "1.1", reference: "1.1" });
  assert.equal(headingValue(details), "1.2 Details");
  assert.deepEqual(details.data?.kaleidl, { assignment: "1.2", reference: "1.2" });
  assert.equal(headingValue(requirements), "2 Requirements");
  assert.deepEqual(requirements.data?.kaleidl, { assignment: "2", reference: "Clause 2" });
  // The skipped level nests under the nearest preceding lower-depth
  // heading: the h3 is a subclause of the second clause, not the first.
  assert.equal(headingValue(deep), "2.1 Deep");
  assert.deepEqual(deep.data?.kaleidl, { assignment: "2.1", reference: "2.1" });
  assert.equal(headingValue(implementation), "2.2 Implementation");
  assert.deepEqual(implementation.data?.kaleidl, { assignment: "2.2", reference: "2.2" });
});

test("explicit ids win and slug ids derive from the heading text", () => {
  const tree = root(
    heading(1, "My Heading!", { hProperties: { id: "custom" } }),
    heading(1, "Second Heading", { kaleidlId: "second" }),
    heading(1, "Third Heading"),
    paragraph("see", undefined),
    { type: "paragraph", children: [link("#custom", "a"), text(" "), link("#second", "b"), text(" "), link("#third-heading", "c")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [first, second, third] = tree.children!;
  assert.deepEqual(first.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.deepEqual(second.data?.kaleidl, { assignment: "2", reference: "Clause 2" });
  assert.deepEqual(third.data?.kaleidl, { assignment: "3", reference: "Clause 3" });
  const links = tree.children![4].children!;
  assert.equal(linkText(links[0]), "Clause 1");
  assert.equal(linkText(links[2]), "Clause 2");
  assert.equal(linkText(links[4]), "Clause 3");
});

test("an explicit id is kept verbatim even when a slug would collide with it", () => {
  const tree = root(
    heading(1, "Overview"),
    heading(1, "Explicit", { hProperties: { id: "overview" } }),
    { type: "paragraph", children: [link("#overview", "a"), text(" "), link("#overview-2", "b")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [slugged, explicit] = tree.children!;
  assert.deepEqual(slugged.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.deepEqual(explicit.data?.kaleidl, { assignment: "2", reference: "Clause 2" });
  const links = tree.children![2].children!;
  assert.equal(linkText(links[0]), "Clause 2");
  assert.equal(linkText(links[2]), "Clause 1");
});

test("slug collisions get -2, -3, ... in document order", () => {
  const tree = root(
    heading(1, "Introduction"),
    heading(1, "Introduction"),
    heading(1, "Introduction"),
    { type: "paragraph", children: [link("#introduction", "a"), text(" "), link("#introduction-2", "b"), text(" "), link("#introduction-3", "c")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [first, second, third] = tree.children!;
  assert.deepEqual(first.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.deepEqual(second.data?.kaleidl, { assignment: "2", reference: "Clause 2" });
  assert.deepEqual(third.data?.kaleidl, { assignment: "3", reference: "Clause 3" });
  const links = tree.children![3].children!;
  assert.equal(linkText(links[0]), "Clause 1");
  assert.equal(linkText(links[2]), "Clause 2");
  assert.equal(linkText(links[4]), "Clause 3");
});

test("a heading slug that comes out empty falls back to a generated id", () => {
  const tree = root(
    heading(1, ""),
    { type: "heading", depth: 2, children: [] },
    { type: "paragraph", children: [link("#clause-1", "a"), text(" "), link("#subclause-1", "b")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [clause, subclause] = tree.children!;
  assert.deepEqual(clause.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.deepEqual(subclause.data?.kaleidl, { assignment: "1.1", reference: "1.1" });
  const links = tree.children![2].children!;
  assert.equal(linkText(links[0]), "Clause 1");
  assert.equal(linkText(links[2]), "1.1");
});

test("tables become table elements with table-<n> or explicit ids", () => {
  const tree = root(
    heading(1, "Scope"),
    table(),
    table(),
    table({ hProperties: { id: "table-data" } }),
    { type: "paragraph", children: [link("#table-1", "a"), text(" "), link("#table-2", "b"), text(" "), link("#table-data", "c")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [, first, second, explicit] = tree.children!;
  assert.deepEqual(first.data?.kaleidl, { assignment: "Table 1", reference: "Table 1" });
  assert.deepEqual(second.data?.kaleidl, { assignment: "Table 2", reference: "Table 2" });
  assert.deepEqual(explicit.data?.kaleidl, { assignment: "Table 3", reference: "Table 3" });
  const links = tree.children![4].children!;
  assert.equal(linkText(links[0]), "Table 1");
  assert.equal(linkText(links[2]), "Table 2");
  assert.equal(linkText(links[4]), "Table 3");
});

test("numberTables: false leaves tables unlabeled and their links untouched", () => {
  const tree = root(
    heading(1, "Scope"),
    table(),
    { type: "paragraph", children: [link("#table-1", "a"), text(" "), link("#scope", "b")] },
  );
  run(tree, { profile: PROFILE_YAML, numberTables: false });
  const [, tableNode] = tree.children!;
  assert.equal(tableNode.data?.kaleidl, undefined);
  assert.equal(headingValue(tree.children![0]), "1 Scope");
  const links = tree.children![2].children!;
  assert.equal(linkText(links[0]), "a");
  assert.equal(linkText(links[2]), "Clause 1");
});

test("data.kaleidlType blocks are numbered as that element type", () => {
  const tree = root(
    heading(1, "Scope"),
    {
      type: "paragraph",
      data: { kaleidlType: "figure", hProperties: { id: "fig-arch" } },
      children: [text("Architecture")],
    },
    { type: "code", data: { kaleidlType: "formula" }, value: "E = mc2" },
    {
      type: "paragraph",
      data: { kaleidlType: "figure" },
      children: [text("Second Figure")],
    },
    { type: "paragraph", children: [text("no type")] },
    {
      type: "paragraph",
      children: [
        { type: "emphasis", data: { kaleidlType: "figure" }, children: [text("inline")] },
      ],
    },
    { type: "paragraph", children: [link("#fig-arch", "a"), text(" "), link("#e-mc2", "b"), text(" "), link("#second-figure", "c")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [, figure, formula, secondFigure, plain] = tree.children!;
  assert.deepEqual(figure.data?.kaleidl, { assignment: "Figure 1", reference: "Figure 1" });
  assert.deepEqual(formula.data?.kaleidl, { assignment: "(1)", reference: "Formula (1)" });
  // The inline emphasis carrying kaleidlType is not a block element and
  // does not consume a figure number.
  assert.deepEqual(secondFigure.data?.kaleidl, { assignment: "Figure 2", reference: "Figure 2" });
  assert.equal(plain.data, undefined);
  const links = tree.children![6].children!;
  assert.equal(linkText(links[0]), "Figure 1");
  assert.equal(linkText(links[2]), "Formula (1)");
  assert.equal(linkText(links[4]), "Figure 2");
});

test("data.kaleidl is attached to every labeled element and existing data is preserved", () => {
  const tree = root(
    heading(1, "Scope", { existing: "kept" }),
    table(),
    { type: "paragraph", data: { kaleidlType: "figure", existing: "kept" }, children: [text("Architecture")] },
  );
  run(tree, { profile: PROFILE_YAML });
  const [headingNode, tableNode, figureNode] = tree.children!;
  assert.deepEqual(headingNode.data, {
    existing: "kept",
    kaleidl: { assignment: "1", reference: "Clause 1" },
  });
  assert.deepEqual(tableNode.data, {
    kaleidl: { assignment: "Table 1", reference: "Table 1" },
  });
  assert.deepEqual(figureNode.data, {
    existing: "kept",
    kaleidlType: "figure",
    kaleidl: { assignment: "Figure 1", reference: "Figure 1" },
  });
});

test("links to known ids are rewritten to the reference label; unknown ids stay", () => {
  const tree = root(
    heading(1, "Scope"),
    heading(2, "General"),
    {
      type: "paragraph",
      children: [
        link("#scope", "known"),
        text(" "),
        link("#general", "known nested"),
        text(" "),
        link("#missing", "unknown"),
        text(" "),
        link("https://example.com/#scope", "external"),
      ],
    },
  );
  run(tree, { profile: PROFILE_YAML });
  const links = tree.children![2].children!;
  assert.equal(linkText(links[0]), "Clause 1");
  assert.deepEqual(links[0].children, [{ type: "text", value: "Clause 1" }]);
  assert.equal(links[0].url, "#scope");
  assert.equal(linkText(links[2]), "1.1");
  assert.equal(linkText(links[4]), "unknown");
  assert.deepEqual(links[4].children, [{ type: "text", value: "unknown" }]);
  assert.equal(linkText(links[6]), "external");
  assert.equal(links[6].url, "https://example.com/#scope");
});

test("prefixHeadings: false keeps heading text while still attaching data.kaleidl", () => {
  const tree = root(heading(1, "Scope"), heading(2, "General"));
  run(tree, { profile: PROFILE_YAML, prefixHeadings: false });
  const [scope, general] = tree.children!;
  assert.equal(headingValue(scope), "Scope");
  assert.equal(headingValue(general), "General");
  assert.deepEqual(scope.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
  assert.deepEqual(general.data?.kaleidl, { assignment: "1.1", reference: "1.1" });
});

test("rewriteLinks: false keeps link text while headings are still prefixed", () => {
  const tree = root(
    heading(1, "Scope"),
    { type: "paragraph", children: [link("#scope", "go")] },
  );
  run(tree, { profile: PROFILE_YAML, rewriteLinks: false });
  assert.equal(headingValue(tree.children![0]), "1 Scope");
  const links = tree.children![1].children!;
  assert.equal(linkText(links[0]), "go");
});

test("a heading whose first child is not text gets a leading text node", () => {
  const tree = root({
    type: "heading",
    depth: 1,
    children: [
      { type: "emphasis", children: [text("Scope")] },
    ],
  });
  run(tree, { profile: PROFILE_YAML });
  const node = tree.children![0];
  assert.deepEqual(node.children?.[0], { type: "text", value: "1 " });
  assert.equal(node.children?.[1].type, "emphasis");
  assert.deepEqual(node.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
});

test("headingTypes remaps depths to content element types", () => {
  const tree = root(
    heading(1, "Annex A"),
    heading(2, "First clause"),
    heading(3, "Sub"),
    table(),
    { type: "paragraph", data: { kaleidlType: "figure" }, children: [text("Fig here")] },
    heading(2, "Second clause"),
    heading(1, "Annex B"),
  );
  run(tree, {
    profile: PROFILE_YAML,
    headingTypes: { 1: "annex", 2: "clause", 3: "subclause" },
  });
  const [, clause, sub, tableNode, figure, clause2, annexB] = tree.children!;
  assert.deepEqual(clause.data?.kaleidl, { assignment: "A.1", reference: "Clause A.1" });
  assert.deepEqual(sub.data?.kaleidl, { assignment: "A.1.1", reference: "A.1.1" });
  assert.deepEqual(tableNode.data?.kaleidl, { assignment: "Table A.1", reference: "Table A.1" });
  assert.deepEqual(figure.data?.kaleidl, { assignment: "Figure A.1", reference: "Figure A.1" });
  assert.deepEqual(clause2.data?.kaleidl, { assignment: "A.2", reference: "Clause A.2" });
  assert.deepEqual(annexB.data?.kaleidl, { assignment: "Annex B", reference: "Annex B" });
});

test("a heading's data.kaleidlType overrides headingTypes", () => {
  const tree = root(
    heading(1, "Mine", { kaleidlType: "annex" }),
    heading(1, "Next"),
  );
  run(tree, { profile: PROFILE_YAML });
  const [annex, clause] = tree.children!;
  assert.deepEqual(annex.data?.kaleidl, { assignment: "Annex A", reference: "Annex A" });
  assert.deepEqual(clause.data?.kaleidl, { assignment: "1", reference: "Clause 1" });
});

test("YAML and LML profile sources produce identical trees", () => {
  const build = () =>
    root(
      heading(1, "Scope"),
      heading(2, "General"),
      paragraph("body"),
      table(),
      { type: "paragraph", data: { kaleidlType: "figure" }, children: [text("Architecture")] },
      heading(1, "Requirements"),
      { type: "paragraph", children: [link("#scope", "a")] },
    );
  const fromYaml = run(build(), { profile: PROFILE_YAML });
  const fromLml = run(build(), { profile: PROFILE_LML });
  assert.deepEqual(fromYaml, fromLml);
});

test("the host labels vocabulary resolves through a YAML profile", () => {
  const tree = root(heading(1, "Scope"), heading(2, "General"));
  run(tree, { profile: MN112A_YAML, labels: { clause: "Article" } });
  assert.deepEqual(tree.children![0].data?.kaleidl, {
    assignment: "Article 1",
    reference: "Article 1",
  });
  assert.equal(headingValue(tree.children![0]), "Article 1 Scope");
  assert.deepEqual(tree.children![1].data?.kaleidl, { assignment: "1.1", reference: "1.1" });
});

test("documents with no headings are handled gracefully", () => {
  const empty = root();
  run(empty, { profile: PROFILE_YAML });
  assert.deepEqual(empty, { type: "root", children: [] });

  const body = root(paragraph("just text"), table());
  run(body, { profile: PROFILE_YAML });
  assert.equal(body.children![0].data, undefined);
  assert.deepEqual(body.children![1].data?.kaleidl, {
    assignment: "Table 1",
    reference: "Table 1",
  });
});

test("a malformed profile source is a ParseError", () => {
  assert.throws(
    () => remarkKaleidl({ profile: "instance Broken <" }),
    (error: unknown) => error instanceof ParseError && /LML profile parse failed/.test(error.message),
  );
  assert.throws(
    () => remarkKaleidl({ profile: "not: a profile\n" }),
    (error: unknown) => error instanceof ParseError,
  );
});
