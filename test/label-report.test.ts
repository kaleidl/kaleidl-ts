/**
 * Error-tolerant labeling (kaleidl/kaleidl-rs#136, kaleidl/kaleidl-ts#123):
 * `Engine.labelReport` takes the same plan as `label` but records a
 * per-element rendering failure in `errors` and omits that element from
 * the result, instead of aborting the run. A planning failure yields an
 * empty result and the single planning error; with no errors the report
 * equals `label`.
 */
import { test } from "node:test";
import assert from "node:assert";
import {
  Element,
  Engine,
  loadProfile,
  Profile,
  ResolutionError,
  labelErrorDiagnostic,
  labelErrorDiagnostics,
} from "../src/index.js";

const REPORT_YAML = `
schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Report style"
    contexts: [ref: DocContext]
    labellers:
      - "id:clause_labeller"
      - "id:plain_labeller"
      - "id:bad_no_target_labeller"
      - "id:bad_unknown_labeller"
      - "id:bad_h_labeller"
      - "id:cyc_a_labeller"
      - "id:cyc_b_labeller"
      - "id:dep_labeller"
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: PlainTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: TargetTemplate
  type: LabelTemplate
  properties: { pattern: "see %target" }
- name: TargetHeaderTemplate
  type: LabelTemplate
  properties: { pattern: "see %target_h" }
- name: PlainTextTemplate
  type: LabelTemplate
  properties: { pattern: "Plain" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: { ref: DocContext }
    type: clause
    sequence: { ref: DecimalNumericSequence }
    template: [ref: PlainTemplate]
    anchor: "clause-%h"
- name: plain_labeller
  type: Labeller
  properties:
    id: plain_labeller
    context: { ref: DocContext }
    type: plain
    template: [ref: PlainTextTemplate]
- name: bad_no_target_labeller
  type: Labeller
  properties:
    id: bad_no_target_labeller
    context: { ref: DocContext }
    type: bad_no_target
    template: [ref: TargetTemplate]
- name: bad_unknown_labeller
  type: Labeller
  properties:
    id: bad_unknown_labeller
    context: { ref: DocContext }
    type: bad_unknown
    template: [ref: TargetTemplate]
- name: bad_h_labeller
  type: Labeller
  properties:
    id: bad_h_labeller
    context: { ref: DocContext }
    type: bad_h
    template: [ref: TargetHeaderTemplate]
- name: cyc_a_labeller
  type: Labeller
  properties:
    id: cyc_a_labeller
    context: { ref: DocContext }
    type: cyc_a
    template: [ref: TargetTemplate]
- name: cyc_b_labeller
  type: Labeller
  properties:
    id: cyc_b_labeller
    context: { ref: DocContext }
    type: cyc_b
    template: [ref: TargetTemplate]
- name: dep_labeller
  type: Labeller
  properties:
    id: dep_labeller
    context: { ref: DocContext }
    type: dep
    template: [ref: TargetTemplate]
`;

function reportProfile() {
  return loadProfile(REPORT_YAML);
}

test("a report with no errors equals label() — labels, manifest and anchors", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "clause", id: "c1" }),
      new Element({ type: "clause", id: "c2" }),
      new Element({ type: "dep", id: "cite", target: "c1" }),
      new Element({ type: "plain", id: "p1" }),
    ],
  });
  const profile = reportProfile();
  const strict = new Engine(profile).label(
    new Element({
      type: "document",
      id: "doc",
      context: "DocContext",
      children: [
        new Element({ type: "clause", id: "c1" }),
        new Element({ type: "clause", id: "c2" }),
        new Element({ type: "dep", id: "cite", target: "c1" }),
        new Element({ type: "plain", id: "p1" }),
      ],
    }),
  );
  const report = new Engine(profile).labelReport(tree);
  assert.deepStrictEqual(report.errors, []);
  assert.deepStrictEqual(
    [...report.result].map((label) => ({ ...label })),
    [...strict.result].map((label) => ({ ...label })),
  );
  assert.deepStrictEqual(report.result.manifest(), strict.result.manifest());
  assert.deepStrictEqual(
    report.result.anchorsByElementId(),
    strict.result.anchorsByElementId(),
  );
  assert.strictEqual(report.result.labelsByElementId().cite.value, "see 1");
  assert.strictEqual(report.result.labelsByElementId().cite.anchor, null);
});

test("a render failure is recorded per element and the rest are still labeled", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "clause", id: "c1" }),
      new Element({ type: "clause", id: "c2" }),
      new Element({ type: "bad_no_target", id: "bad_no_target" }),
      new Element({ type: "bad_unknown", id: "bad_unknown", target: "nowhere" }),
      new Element({ type: "plain", id: "plain" }),
      new Element({ type: "bad_h", id: "bad_h", target: "plain" }),
      new Element({ type: "cyc_a", id: "cyc_a", target: "cyc_b" }),
      new Element({ type: "cyc_b", id: "cyc_b", target: "cyc_a" }),
      new Element({ type: "dep", id: "dep", target: "bad_unknown" }),
      new Element({ type: "clause", id: "c3" }),
      new Element({ type: "bad_no_target" }),
    ],
  });
  const report = new Engine(reportProfile()).labelReport(tree);
  assert.deepStrictEqual(
    [...report.result].map((label) => [label.contentElement, label.value]),
    [
      ["c1", "1"],
      ["c2", "2"],
      ["plain", "Plain"],
      ["c3", "3"],
    ],
  );
  assert.deepStrictEqual(
    report.result.anchorsByElementId(),
    { c1: "clause-1", c2: "clause-2", c3: "clause-3" },
  );
  assert.deepStrictEqual(report.errors, [
    {
      element: "bad_no_target",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'template "see %target" uses %target but the element has no target',
    },
    {
      element: "bad_unknown",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'target reference names no labeled element: "nowhere"',
    },
    {
      element: "bad_h",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'template uses %target_h but the target element "plain" has no hierarchical label',
    },
    {
      element: "cyc_a",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'cyclic target reference through element "cyc_b"',
    },
    {
      element: "cyc_b",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'cyclic target reference through element "cyc_a"',
    },
    {
      element: "dep",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'target reference names no labeled element: "nowhere"',
    },
    {
      element: null,
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'template "see %target" uses %target but the element has no target',
    },
  ]);
  // The element without an id is omitted from the id-keyed maps.
  assert.deepStrictEqual(Object.keys(report.result.labelsByElementId()), [
    "c1",
    "c2",
    "plain",
    "c3",
  ]);
  assert.deepStrictEqual(Object.keys(report.result.manifest()), [
    "c1",
    "c2",
    "plain",
    "c3",
  ]);
});

test("strict label() still throws on the same failures", () => {
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [new Element({ type: "bad_no_target", id: "bad" })],
  });
  assert.throws(
    () => new Engine(reportProfile()).label(tree),
    (error: unknown) =>
      error instanceof ResolutionError &&
      error.message === 'template "see %target" uses %target but the element has no target',
  );
});

test("a planning failure yields an empty result and the single planning error", () => {
  const profile = new Profile({
    C: { name: "C", type: "LabelContext", properties: { name: "clause" } },
    T: { name: "T", type: "LabelTemplate", properties: { pattern: "%n" } },
    S: {
      name: "S",
      type: "CharacterSequence",
      properties: { characters: ["A", "B"], expansion_rule: "none" },
    },
    L: {
      name: "L",
      type: "Labeller",
      properties: {
        id: "l",
        type: "clause",
        context: { ref: "C" },
        sequence: { ref: "S" },
        template: [{ ref: "T" }],
      },
    },
  });
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "C",
    children: [1, 2, 3].map((n) => new Element({ type: "clause", id: `c${n}` })),
  });
  const report = new Engine(profile).labelReport(tree);
  assert.strictEqual(report.result.size, 0);
  assert.deepStrictEqual([...report.result], []);
  assert.deepStrictEqual(report.result.labelsByElementId(), {});
  assert.deepStrictEqual(report.errors, [
    {
      element: null,
      code: "KALEIDL_SEQUENCE_EXHAUSTED",
      message: "sequence exhausted at position 3 (expansion_rule none)",
    },
  ]);

  // A missing sequence is a ResolutionError surfaced through the same map.
  const unresolved = new Profile({
    C: { name: "C", type: "LabelContext", properties: { name: "clause" } },
    T: { name: "T", type: "LabelTemplate", properties: { pattern: "%n" } },
    L: {
      name: "L",
      type: "Labeller",
      properties: {
        id: "l",
        type: "clause",
        context: { ref: "C" },
        sequence: { ref: "Nope" },
        template: [{ ref: "T" }],
      },
    },
  });
  const unresolvedReport = new Engine(unresolved).labelReport(
    new Element({
      type: "document",
      id: "doc",
      context: "C",
      children: [new Element({ type: "clause", id: "c1" })],
    }),
  );
  assert.strictEqual(unresolvedReport.result.size, 0);
  assert.deepStrictEqual(unresolvedReport.errors, [
    {
      element: null,
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'undefined sequence: "Nope"',
    },
  ]);
});

test("label error diagnostics map code, message and the kaleidl.element extension", () => {
  const errors = [
    {
      element: "bad_no_target",
      code: "KALEIDL_RESOLUTION_ERROR",
      message: 'template "%target" uses %target but the element has no target',
    },
    { element: null, code: "KALEIDL_SEQUENCE_EXHAUSTED", message: "exhausted" },
  ];
  const diagnostics = labelErrorDiagnostics(errors);
  assert.deepStrictEqual(diagnostics, errors.map(labelErrorDiagnostic));
  assert.strictEqual(diagnostics[0].code, "KALEIDL_RESOLUTION_ERROR");
  assert.strictEqual(diagnostics[0].severity, "error");
  assert.strictEqual(diagnostics[0].message, errors[0].message);
  assert.deepStrictEqual(diagnostics[0].metadata, { "kaleidl.element": "bad_no_target" });
  assert.strictEqual(diagnostics[0].classification, "public");
  assert.strictEqual(diagnostics[1].code, "KALEIDL_SEQUENCE_EXHAUSTED");
  assert.strictEqual(diagnostics[1].metadata, undefined);
  assert.strictEqual(diagnostics[1].classification, "public");
});

test("a dependent of an element that fails target resolution fails on the next pass", () => {
  const profile = loadProfile(`
schema: mn112/1
instances:
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: ClauseLabeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
    global_template: [ref: ClauseGlobalTemplate]
    anchor: "anchor-%target_h"
- name: RefLabeller
  type: Labeller
  properties:
    id: ref_labeller
    context: {ref: DocContext}
    type: ref
    template: [ref: RefTemplate]
- name: NoteLabeller
  type: Labeller
  properties:
    id: note_labeller
    context: {ref: DocContext}
    type: note
    template: [ref: NoteTemplate]
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: ClauseGlobalTemplate
  type: LabelTemplate
  properties: { pattern: "Clause %n" }
- name: RefTemplate
  type: LabelTemplate
  properties: { pattern: "%target" }
- name: NoteTemplate
  type: LabelTemplate
  properties: { pattern: "NOTE" }
`);
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "clause", id: "c_bad", target: "n1" }),
      new Element({ type: "note", id: "n1" }),
      new Element({ type: "ref", id: "dep", target: "c_bad" }),
      new Element({ type: "clause", id: "c_ok", target: "c_ok" }),
    ],
  });
  const report = new Engine(profile).labelReport(tree);
  assert.deepStrictEqual(
    report.errors.map((error) => [error.element, error.code]),
    [
      ["c_bad", "KALEIDL_RESOLUTION_ERROR"],
      ["dep", "KALEIDL_RESOLUTION_ERROR"],
    ],
  );
  assert.match(
    report.errors[0].message,
    /%target_h but the target element "n1" has no hierarchical label/,
  );
  assert.match(
    report.errors[1].message,
    /target reference names no labeled element: "c_bad"/,
  );
  const labels = report.result.labelsByElementId();
  assert.strictEqual(labels.c_bad, undefined);
  assert.strictEqual(labels.dep, undefined);
  assert.strictEqual(labels.n1.value, "NOTE");
  assert.strictEqual(labels.c_ok.value, "2");
  assert.strictEqual(labels.c_ok.anchor, "anchor-2");
});

test("anchors of failed elements do not consume collision suffixes", () => {
  const profile = loadProfile(`
schema: mn112/1
instances:
- name: DocContext
  type: LabelContext
  properties: { name: document }
- name: GoodLabeller
  type: Labeller
  properties:
    id: good_labeller
    context: {ref: DocContext}
    type: good
    sequence: {ref: DecimalNumericSequence}
    template: [ref: GoodTemplate]
    anchor: "dup"
- name: BadLabeller
  type: Labeller
  properties:
    id: bad_labeller
    context: {ref: DocContext}
    type: bad
    sequence: {ref: DecimalNumericSequence}
    template: [ref: BadTemplate]
    anchor: "dup"
- name: GoodTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: BadTemplate
  type: LabelTemplate
  properties:
    pattern: "%n"
    condition: { type: "element_count_gte", threshold: 1 }
`);
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "good", id: "g1" }),
      new Element({ type: "bad", id: "b1" }),
      new Element({ type: "good", id: "g2" }),
    ],
  });
  const report = new Engine(profile).labelReport(tree);
  assert.deepStrictEqual(report.errors, [
    {
      element: "b1",
      code: "KALEIDL_ERROR",
      message: 'unknown label context condition type: "element_count_gte"',
    },
  ]);
  assert.deepStrictEqual(report.result.anchorsByElementId(), {
    g1: "dup",
    g2: "dup-2",
  });
});

test("errors are ordered by the document plan, not by failure phase", () => {
  // A target-resolution failure at plan index 0 and a render failure at
  // plan index 1 come out in document order.
  const tree = new Element({
    type: "document",
    id: "doc",
    context: "DocContext",
    children: [
      new Element({ type: "dep", id: "first", target: "ghost" }),
      new Element({ type: "bad_no_target", id: "second" }),
      new Element({ type: "dep", id: "third", target: "ghost2" }),
    ],
  });
  const report = new Engine(reportProfile()).labelReport(tree);
  assert.deepStrictEqual(
    report.errors.map((error) => error.element),
    ["first", "second", "third"],
  );
  for (const error of report.errors) {
    assert.strictEqual(error.code, "KALEIDL_RESOLUTION_ERROR");
  }
  assert.deepStrictEqual(report.result.labelsByElementId(), {});
});
