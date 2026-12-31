/**
 * The wasm core (kaleidl/kaleidl.github.io#115): `WasmCore` wraps the
 * kaleidl-wasm package — the kaleidl-rs core built by wasm-bindgen
 * `--target web` — and returns the same `Result` the pure engine does.
 * The package directory comes from KALEIDL_WASM_PKG (default
 * `../kaleidl-rs/wasm/pkg`, where kaleidl-rs builds it); the test skips
 * when no package is present.
 */
import { test } from "node:test";
import assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import {
  Element,
  loadProfile,
  profileToCompiled,
  Engine,
  WasmCore,
} from "../src/index.js";
import { loadLmlFile } from "../src/node.js";

const VECTORS = path.resolve(import.meta.dirname ?? ".", "..", "vectors");
const PKG_DIR =
  process.env.KALEIDL_WASM_PKG ??
  path.resolve(import.meta.dirname ?? ".", "..", "..", "kaleidl-rs", "wasm", "pkg");
const PKG_JS = path.join(PKG_DIR, "kaleidl_wasm.js");
const PKG_WASM = path.join(PKG_DIR, "kaleidl_wasm_bg.wasm");
const HAVE_PKG = fs.existsSync(PKG_JS) && fs.existsSync(PKG_WASM);
const SKIP = HAVE_PKG ? false : `no wasm pkg at ${PKG_DIR} (build kaleidl-rs wasm/pkg)`;

async function loadCore(): Promise<WasmCore> {
  const pkg = await import(pathToFileURL(PKG_JS).href);
  const bytes = fs.readFileSync(PKG_WASM);
  const response = new Response(bytes, { headers: { "Content-Type": "application/wasm" } });
  return WasmCore.load(
    {
      init: pkg.default,
      manifest: pkg.manifest,
      manifest_compiled: pkg.manifest_compiled,
      compile_profile: pkg.compile_profile,
      Session: pkg.Session,
      load_cldr_data_text: pkg.load_cldr_data_text,
      set_cldr_artifact: pkg.set_cldr_artifact,
      version: pkg.version,
    },
    { module_or_path: response },
  );
}

// The rhoella-cldr data the in-memory source is installed from: the
// directory the native runtimes read (RHOELLA_CLDR_DATA), or the sibling
// checkout; without one the CLDR cases below skip, saying why.
const CLDR_DIR =
  process.env.RHOELLA_CLDR_DATA ??
  path.resolve(import.meta.dirname ?? ".", "..", "..", "rhoella-cldr", "data");
const HAVE_CLDR = fs.existsSync(path.join(CLDR_DIR, "manifest.json"));

function loadTree(name: string): Element {
  const data = JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", name), "utf-8"));
  const build = (node: any): Element =>
    new Element({
      type: node.type,
      id: node.id,
      context: node.context,
      definition: node.definition,
      number: node.number,
      children: (node.children ?? []).map(build),
    });
  return build(data.root);
}

function loadProfileText(name: string): string {
  return fs.readFileSync(path.join(VECTORS, "profiles", name), "utf-8");
}

function loadExpected(name: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(path.join(VECTORS, "expected", name), "utf-8"));
}

/** The wrapper's Result manifest in the core's own shape: a core
 * predating anchors (kaleidl/kaleidl-rs#136) carries no `anchor` member
 * in its manifest entries, so it is dropped before comparing against
 * the core's output; a core with anchors compares unchanged. */
function inCoreManifestShape(
  manifest: Record<string, any>,
  coreManifest: Record<string, any>,
): Record<string, any> {
  const hasAnchor = Object.values(coreManifest).some(
    (entry: any) => entry != null && "anchor" in entry,
  );
  if (hasAnchor) return manifest;
  const out: Record<string, any> = {};
  for (const [id, entry] of Object.entries(manifest)) {
    const { anchor: _anchor, ...rest } = entry as Record<string, any>;
    out[id] = rest;
  }
  return out;
}

test("the wasm core labels the golden tree like the pure engine", { skip: SKIP }, async () => {
  const core = await loadCore();
  assert.match(core.version, /^\d+\.\d+\.\d+/);
  const tree = loadTree("golden-tree.json");
  const expected = loadExpected("golden-tree-labels.json");
  for (const profile of ["iso_iec_label_style.yaml", "iso_iec_label_style.lml"]) {
    const result = core.label(loadProfileText(profile), tree);
    const got: Record<string, any> = {};
    for (const [id, label] of Object.entries(result.labelsByElementId())) {
      got[id] = { assignment: label.value, reference: label.reference };
    }
    assert.deepStrictEqual(got, expected, profile);
  }
});

test("the wasm core carries the full label record and the same manifest bytes", { skip: SKIP }, async () => {
  const core = await loadCore();
  const tree = loadTree("golden-tree.json");
  const profile = loadProfileText("iso_iec_label_style.lml");
  const result = core.label(profile, tree);
  const manifest = result.manifest();
  assert.deepStrictEqual(manifest.scope, {
    assignment: "1",
    reference: "Clause 1",
    hierarchical: "1",
    sequence_value: "1",
    position: 1,
    labeller_id: "clause_labeller",
    anchor: null,
  });
  assert.deepStrictEqual(manifest.fig_a1_a, {
    assignment: "Figure A.1 a)",
    reference: "Figure A.1 a)",
    hierarchical: "A.1.a",
    sequence_value: "a",
    position: 1,
    labeller_id: "subfigure_labeller",
    anchor: null,
  });
  // The Result the wrapper builds prints the same bytes the core prints
  // (in the pinned core's manifest shape, before anchors when the core
  // predates them).
  const json = result.manifestJson();
  assert.ok(json.endsWith("\n"));
  const coreJson = core.manifestJson(profile, tree);
  const coreManifest = JSON.parse(coreJson) as Record<string, any>;
  const inCoreShape = inCoreManifestShape(result.manifest(), coreManifest);
  assert.deepStrictEqual(inCoreShape, coreManifest);
  assert.strictEqual(JSON.stringify(inCoreShape, null, 2) + "\n", coreJson);
  // The full Label surface of the wrapper equals the pure engine's walk
  // (the pure engine reads the LML through the sealed parser artifact).
  const pure = new Engine(await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml")))
    .label(tree).result;
  assert.deepStrictEqual([...result], [...pure]);
});

// Incremental relabel through the core (kaleidl/kaleidl-rs#91): a session
// labels the golden tree once, then a replaced subtree relabels to the
// full labeling of the edited document — labels and manifest alike.
test("a wasm session relabels a subtree to the full labeling", { skip: SKIP }, async () => {
  const core = await loadCore();
  const tree = loadTree("golden-tree.json");
  const profile = loadProfileText("iso_iec_label_style.lml");
  const session = core.session(profile, tree);
  const full = () => [...core.label(profile, session.document)].map((label) => ({ ...label }));
  assert.deepStrictEqual([...session.result()].map((label) => ({ ...label })), full());

  // Append a clause to the annex's children, the way an edit would.
  const annexIndex = tree.children.findIndex((child) => child.id === "annex_a");
  const annex = tree.children[annexIndex];
  const edited = new Element({
    type: annex.type,
    id: annex.id,
    context: annex.context,
    children: [
      ...annex.children,
      new Element({ type: "clause", id: "added_clause", context: "ClauseContext" }),
    ],
  });
  const relabeled = session.relabel([annexIndex], edited);
  assert.deepStrictEqual([...relabeled].map((label) => ({ ...label })), full());
  const coreManifest = core.manifest(profile, session.document);
  assert.deepStrictEqual(
    inCoreManifestShape(relabeled.manifest(), coreManifest),
    coreManifest,
  );

  // A second relabel on the same session stays equal too.
  const twice = new Element({
    type: edited.type,
    id: edited.id,
    context: edited.context,
    children: edited.children.slice(0, -1),
  });
  const relabeledTwice = session.relabel([annexIndex], twice);
  assert.deepStrictEqual([...relabeledTwice].map((label) => ({ ...label })), full());

  // The core validates the path.
  assert.throws(() => session.relabel([99], twice), /not in the labeled tree/);
});

test("the wasm core applies a host label catalog", { skip: SKIP }, async () => {
  const core = await loadCore();
  const tree = loadTree("vocab-tree.json");
  const catalog = JSON.parse(
    fs.readFileSync(path.join(VECTORS, "documents", "labels-fr.json"), "utf-8"),
  );
  const result = core.label(loadProfileText("vocab-label-style.yaml"), tree, catalog);
  const got: Record<string, any> = {};
  for (const [id, label] of Object.entries(result.labelsByElementId())) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepStrictEqual(got, loadExpected("vocab-tree-labels-fr.json"));
});

test("every preset vector set labels identically through the wasm core and the pure engine", { skip: SKIP }, async () => {
  const core = await loadCore();
  const sets: [string, string, string | null][] = [
    ["iso_iec_label_style.yaml", "golden-tree.json", null],
    ["iso_iec_label_style.yaml", "multi-annex-tree.json", null],
    ["iso_iec_label_style.yaml", "list-levels-tree.json", null],
    ["iso_iec_label_style.yaml", "directives-rules-tree.json", null],
    ["mn112a-label-style.yaml", "mn112a-tree.json", null],
    ["mn112-sequences.yaml", "sequences-tree.json", null],
    ["sequence_zoo_label_style.yaml", "zoo-tree.json", null],
    ["gb_2020_label_style.yaml", "gb-tree.json", null],
    ["jis_2019_label_style.yaml", "jis-tree.json", null],
    ["numerals_2_label_style.yaml", "numerals-2-tree.json", null],
    ["mixed_join_label_style.yaml", "mixed-join-tree.json", null],
    ["parent_separator_label_style.yaml", "parent-separator-tree.json", null],
  ];
  for (const [profileName, treeName, catalogName] of sets) {
    const profileText = loadProfileText(profileName);
    const tree = loadTree(treeName);
    const catalog = catalogName
      ? JSON.parse(fs.readFileSync(path.join(VECTORS, "documents", catalogName), "utf-8"))
      : {};
    const wasmResult = core.label(profileText, tree, catalog);
    const pureResult = new Engine(loadProfile(profileText), catalog).label(tree).result;
    assert.deepStrictEqual(
      [...wasmResult],
      [...pureResult],
      `${profileName} → ${treeName}: the walk matches the pure engine label by label`,
    );
  }
});

test("the wasm core compiles once and labels from the compiled form identically", {
  skip: SKIP,
}, async () => {
  const core = await loadCore();
  const tree = loadTree("golden-tree.json");
  const source = loadProfileText("iso_iec_label_style.lml");
  // The compiled bytes are the core's: the pure engine writes the same.
  assert.strictEqual(core.compileProfile(source), profileToCompiled(await loadLmlFile(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"))));
  const compiled = core.compileProfile(source);
  const fromSource = core.label(source, tree);
  const fromCompiled = core.label(compiled, tree);
  assert.deepStrictEqual([...fromCompiled], [...fromSource]);
  assert.strictEqual(core.manifestJson(compiled, tree), core.manifestJson(source, tree));
});

// The CLDR package from memory (kaleidl/kaleidl-rs#102): once the manifest
// and the plural rules are installed, the wasm core labels the
// cldr-plurals vector — the case that threw CldrError before — byte-exact
// against the expected map, and identically to the pure engine.
test("the wasm core labels the CLDR plurals vector once the package is installed from memory", { skip: SKIP }, async () => {
  const skipCldr = HAVE_CLDR
    ? false
    : `no rhoella-cldr data at ${CLDR_DIR} (set RHOELLA_CLDR_DATA)`;
  if (skipCldr) {
    test.skip(skipCldr);
    return;
  }
  const core = await loadCore();
  const manifest = fs.readFileSync(path.join(CLDR_DIR, "manifest.json"), "utf-8");
  const pluralRules = fs.readFileSync(path.join(CLDR_DIR, "plural-rules.json"), "utf-8");
  const catalog = fs.readFileSync(
    path.join(VECTORS, "documents", "cldr-plurals-labels.json"),
    "utf-8",
  );
  const tree = loadTree("cldr-plurals-tree.json");
  const profile = loadProfileText("cldr_plurals_label_style.yaml");
  assert.throws(() => core.label(profile, tree, JSON.parse(catalog)), /CLDR data/);
  core.loadCldrData(manifest, { "plural-rules.json": pluralRules });
  const got: Record<string, any> = {};
  for (const [id, label] of Object.entries(core.label(profile, tree, JSON.parse(catalog)).labelsByElementId())) {
    got[id] = { assignment: label.value, reference: label.reference };
  }
  assert.deepStrictEqual(got, loadExpected("cldr-plurals-tree-labels.json"));
});

test("the wasm core refuses a broken profile", { skip: SKIP }, async () => {
  const core = await loadCore();
  assert.throws(() => core.label("not a profile", loadTree("golden-tree.json")));
});
