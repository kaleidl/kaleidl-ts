/**
 * LML (LutaML) profile loading — the textual MN 112 realization —
 * through the sealed parsanol `ladl` grammar artifact. This module is
 * browser-pure: the artifact and the parse-tree mapper carry no
 * platform I/O; runtimes (node.ts, the websites) own the wasm glue.
 *
 * Provenance: parsanol/grammars grammars/ladl.parg (the `ladl` flavor,
 * the MN 112 LADL labeling-profile realization), artifact
 * sha256:96883b51d784aafc914a7cc1cfe0e5635382946a8ad27c972eb4370e5cb1d479,
 * compiled with parsanol 1.8.18.2. The registry's corpus freezes the
 * kaleidl golden fixtures. Re-vendor the artifact from parsanol/grammars
 * when its seal changes — never hand-edit it here.
 */
import { LML_ARTIFACT } from "./lml-artifact.js";
import { ParseError, Profile, validateProfileEntries, type Instance } from "./index.js";

export { LML_ARTIFACT } from "./lml-artifact.js";
export const LML_ARTIFACT_CHECKSUM = "sha256:96883b51d784aafc914a7cc1cfe0e5635382946a8ad27c972eb4370e5cb1d479";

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

/** Map a parsanol `lml` parse tree to the Profile the engine consumes. */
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

export function profileFromLmlTree(tree: any): Profile {
  const entries: { name: string; type: string; properties: Record<string, any> }[] = [];
  for (const node of items(tree)) {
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
    entries.push({ name, type, properties });
  }
  validateProfileEntries(entries);
  const instances: Record<string, Instance> = {};
  for (const entry of entries) instances[entry.name] = entry;
  return new Profile(instances);
}
