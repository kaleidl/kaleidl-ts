/**
 * The conformance core in the browser (kaleidl/kaleidl.github.io#115): a
 * thin wrapper over the `kaleidl-wasm` package — the kaleidl-rs `wasm/`
 * crate built by wasm-bindgen `--target web` — that returns the same
 * `Result` the pure engine does, with the same `Label` records in document
 * order. A caller runs the conformance implementation itself where
 * WebAssembly is available and falls back to the pure engine where it is
 * not; the two produce the same labels (the testsuite's `wasm` fuzz row and
 * the site's conformance test hold them to it).
 *
 *   import init, * as pkg from "./pkg/kaleidl_wasm.js";
 *   const core = await WasmCore.load({ init: pkg.default, ...pkg }, new URL("./pkg/kaleidl_wasm_bg.wasm", import.meta.url));
 *   const result = core.label(profileText, tree, vocabulary);
 *   const session = core.session(profileText, tree, vocabulary);   // label once, then
 *   session.relabel([1, 0], editedSubtree);                        // edit per change
 *   core.loadCldrData(manifestText, { "plural-rules.json": text }); // plural selectors
 *
 * `profileText` is the profile source — the LML realization or the YAML
 * one, detected by a `schema:` line as the bindings do — so this path does
 * not need the sealed parser artifact the pure engine loads for LML. A
 * profile that does not change between runs is compiled once
 * (`compileProfile`, kaleidl/kaleidl-rs#92) and the compiled text passed
 * where the source would go: the grammar is then skipped on every label.
 */

import { Element, Result, type Label, type ManifestEntry } from "./index.js";

/** The wasm-bindgen module: its initializer and the bound functions. */
export interface WasmPkg {
  init(module_or_path?: unknown): Promise<unknown>;
  manifest(profile: string, document_json: string, labels_json?: string | null): string;
  manifest_compiled?(
    compiled: string,
    document_json: string,
    labels_json?: string | null,
  ): string;
  compile_profile?(profile_source: string): string;
  /** The stateful relabel session (kaleidl/kaleidl-rs#91). */
  Session?: new (
    compiled: string,
    document_json: string,
    labels_json?: string | null,
  ) => WasmSessionPkg;
  load_cldr_data_text?(manifest: string): void;
  set_cldr_artifact?(path: string, text: string): void;
  version(): string;
}

/** The wasm `Session` object: `relabel` returns the edited document's manifest JSON. */
export interface WasmSessionPkg {
  relabel(path: Uint32Array, subtree_json: string): string;
  manifest(): string;
}

/** The compiled-profile envelope's tag (kaleidl/kaleidl-rs#86). */
const COMPILED_TAG = '"schema":"kaleidl-profile-compiled/1"';

function isCompiled(profile: string): boolean {
  return profile.trimStart().startsWith("{") && profile.includes(COMPILED_TAG);
}

function elementJson(element: Element): Record<string, unknown> {
  const out: Record<string, unknown> = { type: element.type, id: element.id };
  if (element.context) out.context = element.context;
  if (element.definition) out.definition = element.definition;
  if (element.number) out.number = element.number;
  if (element.target) out.target = element.target;
  out.children = (element.children ?? []).map(elementJson);
  return out;
}

function labelFrom(id: string, entry: ManifestEntry): Label {
  return {
    value: entry.assignment,
    reference: entry.reference,
    hierarchical: entry.hierarchical,
    sequenceValue: entry.sequence_value,
    // An explicit-numbered element takes no sequence position.
    position: entry.position ?? undefined,
    labellerId: entry.labeller_id,
    contentElement: id,
    // A core predating anchors omits the member; treat it as absent.
    anchor: entry.anchor ?? null,
  };
}

export class WasmCore {
  private constructor(private readonly pkg: WasmPkg, readonly version: string) {}

  /** Initializes the package (once) and returns the core. */
  static async load(pkg: WasmPkg, module_or_path?: unknown): Promise<WasmCore> {
    await pkg.init(module_or_path);
    return new WasmCore(pkg, pkg.version());
  }

  /**
   * The compiled-profile form of a profile source (kaleidl/kaleidl-rs#92):
   * pass it where the source would go and the grammar is skipped. The
   * bytes are the core's — the same `profileToCompiled` writes in the
   * pure engine.
   */
  compileProfile(profileSource: string): string {
    if (!this.pkg.compile_profile) {
      throw new Error("this kaleidl-wasm package predates compile_profile");
    }
    return this.pkg.compile_profile(profileSource);
  }

  /**
   * The label manifest of a labeled document: every labeled element's full
   * record keyed by element id in document order — the core bin's own
   * output, parsed. `profile` is the profile source or its compiled form.
   */
  manifest(
    profile: string,
    tree: Element,
    labels: Record<string, string> = {},
  ): Record<string, ManifestEntry> {
    return JSON.parse(this.manifestJson(profile, tree, labels));
  }

  /** The manifest as the core prints it: pretty JSON with a trailing newline. */
  manifestJson(
    profile: string,
    tree: Element,
    labels: Record<string, string> = {},
  ): string {
    const catalog = Object.keys(labels).length ? JSON.stringify(labels) : null;
    const document = JSON.stringify(elementJson(tree));
    if (isCompiled(profile)) {
      if (!this.pkg.manifest_compiled) {
        throw new Error("this kaleidl-wasm package predates manifest_compiled");
      }
      return this.pkg.manifest_compiled(profile, document, catalog);
    }
    return this.pkg.manifest(profile, document, catalog);
  }

  /**
   * Labels the tree with the profile source (or its compiled form);
   * returns a `Result` of the same `Label` records the pure engine
   * produces (`Engine#label`), in document order, keyed by element
   * identity and by id.
   */
  label(profile: string, tree: Element, labels: Record<string, string> = {}): Result {
    const manifest = this.manifest(profile, tree, labels);
    return resultOver(manifest, tree);
  }

  /**
   * Installs the rhoella-cldr package from memory (kaleidl/kaleidl-rs#102)
   * so the CLDR plural selectors resolve in the core: `manifest` is the
   * package's manifest.json text and `artifacts` maps each manifest path
   * ("plural-rules.json", "units/en.json", …) to its JSON text — the
   * artifacts the host fetched. Every read stays checksum-verified against
   * the manifest, exactly like the directory source the native runtimes
   * read. Without it, a catalog selector that needs the tables throws and
   * the caller falls back to the pure engine.
   */
  loadCldrData(manifest: string, artifacts: Record<string, string>): void {
    if (!this.pkg.load_cldr_data_text || !this.pkg.set_cldr_artifact) {
      throw new Error("this kaleidl-wasm package predates the CLDR loader");
    }
    this.pkg.load_cldr_data_text(manifest);
    for (const [path, text] of Object.entries(artifacts)) {
      this.pkg.set_cldr_artifact(path, text);
    }
  }

  /**
   * A stateful session over the document (kaleidl/kaleidl-rs#91): the
   * core labels `tree` once from the profile (compiled here when it is
   * not already), and `session.relabel(path, subtree)` re-labels a
   * replaced subtree without re-walking the document. `profile` is the
   * profile source or its compiled form, as for `label`.
   */
  session(profile: string, tree: Element, labels: Record<string, string> = {}): WasmSession {
    if (!this.pkg.Session) {
      throw new Error("this kaleidl-wasm package predates Session");
    }
    const compiled = isCompiled(profile) ? profile : this.compileProfile(profile);
    const catalog = Object.keys(labels).length ? JSON.stringify(labels) : null;
    const session = new this.pkg.Session(compiled, JSON.stringify(elementJson(tree)), catalog);
    return new WasmSession(session, tree);
  }
}

/** The `Result` of a manifest over a tree: every element with an id the
 * manifest records, in document order. */
function resultOver(manifest: Record<string, ManifestEntry>, tree: Element): Result {
  const result = new Result();
  const walk = (element: Element) => {
    const entry = element.id ? manifest[element.id] : undefined;
    if (entry) result.add(labelFrom(element.id, entry), element);
    for (const child of element.children ?? []) walk(child);
  };
  walk(tree);
  return result;
}

/**
 * The conformance core's relabel session (kaleidl/kaleidl-rs#91): the
 * document is labeled once by `WasmCore#session`; `relabel(path,
 * subtree)` hands a replaced subtree to the core and returns the `Result`
 * of the edited document — the same labels a full `WasmCore#label` of
 * it produces. The tree the session holds is edited in place (the
 * replacement becomes its subtree at `path`), so the `Result` keys the
 * caller's own elements.
 */
export class WasmSession {
  private manifest: Record<string, ManifestEntry>;

  // Created by `WasmCore#session`.
  constructor(
    private readonly session: WasmSessionPkg,
    private tree: Element,
  ) {
    this.manifest = JSON.parse(session.manifest());
  }

  /** The document as last labeled or relabeled. */
  get document(): Element {
    return this.tree;
  }

  /** The labels of the document as last labeled or relabeled. */
  result(): Result {
    return resultOver(this.manifest, this.tree);
  }

  /**
   * Re-labels the subtree at `path` (child-index path from the root)
   * with `subtree`; returns the `Result` of the edited document.
   */
  relabel(path: number[], subtree: Element): Result {
    const manifestJson = this.session.relabel(
      Uint32Array.from(path),
      JSON.stringify(elementJson(subtree)),
    );
    this.splice(path, subtree);
    this.manifest = JSON.parse(manifestJson);
    return this.result();
  }

  private splice(path: number[], subtree: Element): void {
    if (path.length === 0) {
      this.tree = subtree;
      return;
    }
    let node = this.tree;
    for (let i = 0; i < path.length - 1; i++) node = node.children[path[i]];
    node.children[path[path.length - 1]] = subtree;
  }
}
