/**
 * LML (LutaML) profile loading — the textual MN 112 realization —
 * through the sealed parsanol `ladl` grammar artifact. This module is
 * browser-pure: the artifact and the parse-tree mapper carry no
 * platform I/O; runtimes (node.ts, the websites) own the wasm glue.
 *
 * Provenance: parsanol/grammars grammars/ladl.parg (the `ladl` flavor,
 * the MN 112 LADL labeling-profile realization), artifact
 * sha256:8589c19b551a97bdd94c20320c14bf45a4d0bb3b23ada2b47d69dfba9a6e8608,
 * compiled with parsanol 1.8.18.3. This seal carries the module syntax
 * of kaleidl/kaleidl-rs#87 on top of the previous ladl source: the
 * top-level `import "path"` directive and the `override` instance
 * keyword. The registry's corpus freezes the kaleidl golden fixtures.
 * Re-vendor the artifact from parsanol/grammars when its seal changes —
 * never hand-edit it here.
 */
import { LML_ARTIFACT } from "./lml-artifact.js";
import { ParseError, Profile, validateProfileEntries, type Instance } from "./index.js";

export { LML_ARTIFACT } from "./lml-artifact.js";
export const LML_ARTIFACT_CHECKSUM = "sha256:8589c19b551a97bdd94c20320c14bf45a4d0bb3b23ada2b47d69dfba9a6e8608";

type Span = { value: string };
type ProseNode = { value?: string; definition_text?: Span };
type ValueNode =
  | { string: Span }
  | { integer: Span }
  | { symbol: Span }
  | { ref: { symbol: Span } }
  | { prose: ProseNode }
  | { array: ValueNode[] }
  | { block: AttrNode[] };
type AttrNode = { attr: { key: Span } & ValueNode };

function unquote(raw: string): string {
  return raw.slice(1, -1).replace(/\\(.)/g, "$1");
}

/**
 * The items of a repetition site (the instance spine, `block`,
 * `array`). The parslet shape law flattens a single iteration to the
 * bare node and an empty repetition to null — normalize to a list.
 */
function items(node: any): any[] {
  if (Array.isArray(node)) return node;
  if (node && typeof node === "object") return [node];
  return [];
}

function mapValue(node: ValueNode): any {
  if ("string" in node) return unquote(node.string.value);
  if ("integer" in node) return Number(node.integer.value);
  if ("symbol" in node) return { ref: node.symbol.value };
  if ("ref" in node) return { ref: node.ref.symbol.value };
  if ("prose" in node) {
    // The `ladl` artifact captures the body as `definition_text` inside the
    // `prose` node; the older `lml` seal carried the braced span directly.
    const prose = node.prose;
    const raw = typeof prose.value === "string" ? prose.value : prose.definition_text?.value ?? "";
    return raw.replace(/^[{ \n\r\t]+/, "").replace(/[}\s]+$/, "");
  }
  if ("array" in node) {
    return items(node.array)
      .filter((item: any) => !item?.comment_line)
      .map((item: any) => mapValue(item));
  }
  if ("block" in node) {
    const out: Record<string, any> = {};
    for (const entry of items(node.block)) {
      if (!entry?.attr) continue;
      out[entry.attr.key.value] = mapValue(entry.attr as ValueNode);
    }
    return out;
  }
  throw new Error("unreachable LML value kind");
}

// A bare span node holding only whitespace — the parse tree of a
// document of blank lines, which carries no instance.
function isBlankSpan(node: any): boolean {
  return (
    node != null &&
    typeof node === "object" &&
    typeof node.offset === "number" &&
    typeof node.value === "string" &&
    node.value.trim() === ""
  );
}

/** One parsed instance declaration: its mapped data and whether the
 * `override` keyword preceded it (kaleidl/kaleidl-rs#87). */
export interface LmlInstanceDecl {
  instance: { name: string; type: string; properties: Record<string, any> };
  override: boolean;
}

/** One LML source's top-level statements (kaleidl/kaleidl-rs#87): its
 * `import "path"` directives in file order, and the instances it
 * declares. */
export interface LmlModule {
  imports: string[];
  instances: LmlInstanceDecl[];
}

/** The lexical-token captures the parsanol/grammars `ladl` artifact adds
 * around keywords and punctuation. They carry no data for the instance
 * model; `decapture` strips them so the mapper sees the tree shape the
 * earlier seal carried. */
const CAPTURE_TOKENS = new Set([
  "keyword_instance",
  "keyword_isa",
  "keyword_definition",
  "keyword_ref",
  "keyword_import",
  "lt_header",
  "equals_attr",
  "semicolon_isa",
  "colon_ref",
  "lparen_ref",
  "rparen_ref",
  "lbrace_attr_block",
  "rbrace_attr_block",
  "lbrace_inline_block",
  "rbrace_inline_block",
  "lbrace_prose_block",
  "rbrace_prose_block",
  "lbracket_array",
  "rbracket_array",
  "comma_array",
  "comma_array_trailing",
]);

/** Strip the registry artifact's lexical-token captures from a parse
 * tree (kaleidl/kaleidl-rs#87): capture-only nodes (punctuation and
 * keywords) are dropped, and the `definition` shorthand's key capture
 * (`key: { keyword_definition: span }`) unwraps to the span. */
export function decapture(node: any): any {
  if (Array.isArray(node)) {
    const out: any[] = [];
    for (const item of node) {
      const cleaned = decapture(item);
      if (
        cleaned &&
        typeof cleaned === "object" &&
        !Array.isArray(cleaned) &&
        Object.keys(cleaned).length === 0
      ) {
        continue;
      }
      out.push(cleaned);
    }
    return out;
  }
  if (node && typeof node === "object") {
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(node)) {
      if (CAPTURE_TOKENS.has(key)) continue;
      if (
        key === "key" &&
        value &&
        typeof value === "object" &&
        "keyword_definition" in (value as Record<string, any>)
      ) {
        out[key] = (value as Record<string, any>).keyword_definition;
        continue;
      }
      out[key] = decapture(value);
    }
    return out;
  }
  return node;
}

/** Map a parsanol `lml` parse tree to the module it declares (no
 * validation, no import resolution — `profileFromLmlTree` and the
 * node file loaders do that). */
export function lmlModuleFromTree(tree: any): LmlModule {
  const imports: string[] = [];
  const instances: LmlInstanceDecl[] = [];
  for (const node of items(decapture(tree))) {
    if (node?.import !== undefined && node?.import !== null) {
      const raw = node.import?.string?.value;
      if (typeof raw !== "string") {
        throw new ParseError('LML parse tree: missing span "string"');
      }
      const path = unquote(raw);
      if (path === "") throw new ParseError("LML import: the path is empty");
      imports.push(path);
      continue;
    }
    const inst = node?.instance;
    if (!inst) {
      // Comments are captured by the `ladl` artifact wherever `sp` appears;
      // skip them at the instance spine. A document of blank lines parses to
      // a bare whitespace span: nothing to map either, and the empty profile,
      // as the reference reads it.
      if (node?.comment_line || isBlankSpan(node)) continue;
      throw new ParseError("LML parse tree: expected an instance node");
    }
    // The quoted-name header form (Type "Name") captures the name with
    // its quotes; normalize to the bare identifier.
    const rawName = inst.name?.value ?? "";
    const name = rawName.startsWith('"') ? unquote(rawName) : rawName;
    const properties: Record<string, any> = {};
    let isaType: string | undefined;
    for (const entry of items(inst.block)) {
      const isa = entry?.isa;
      if (isa) {
        isaType = isa.type?.value;
        continue;
      }
      const attr = entry?.attr;
      if (!attr) continue;
      properties[attr.key.value] = mapValue(attr as ValueNode);
    }
    const type = inst.type?.value ?? isaType;
    if (!name || !type) throw new ParseError("LML parse tree: instance needs name and type");
    instances.push({
      instance: { name, type, properties },
      override: inst.override !== undefined && inst.override !== null,
    });
  }
  return { imports, instances };
}

/** Map a parsanol `lml` parse tree to the Profile the engine consumes.
 * The tree is one LML source without a file path: an `import` in it is
 * an error (only the file loaders resolve imports — use `loadLmlFile`
 * or `loadLmlWithBase`). */
export function profileFromLmlTree(tree: any): Profile {
  const module = lmlModuleFromTree(tree);
  if (module.imports.length > 0) {
    throw new ParseError(
      `LML import ${JSON.stringify(module.imports[0])} requires a base path: load the profile from a file (load_lml_file) or pass its directory (load_lml_with_base)`,
    );
  }
  const decl = module.instances.find((entry) => entry.override);
  if (decl) {
    throw new ParseError(
      `override of instance ${JSON.stringify(decl.instance.name)}: no imported base instance to replace`,
    );
  }
  const entries = module.instances.map((entry) => entry.instance);
  validateProfileEntries(entries);
  const instances: Record<string, Instance> = {};
  for (const entry of entries) instances[entry.name] = entry;
  return new Profile(instances);
}
