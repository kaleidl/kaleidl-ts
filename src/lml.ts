/**
 * LML (LutaML) profile loading — the textual MN 112 realization —
 * through the sealed parsanol `lml` grammar artifact. This module is
 * browser-pure: the artifact and the parse-tree mapper carry no
 * platform I/O; runtimes (node.ts, the websites) own the wasm glue.
 *
 * Provenance: parsanol/grammars grammars/lml.parg, artifact
 * sha256:9ee1ece53ac8b405c6f21fa2c801a976ebcfefbbb46003a2ffbab5cb5d4c9048,
 * compiled with parsanol 1.5.26. The registry's corpus freezes the
 * kaleidl golden fixtures. Re-vendor the artifact from parsanol/grammars
 * when its seal changes — never hand-edit it here.
 */
import { LML_ARTIFACT } from "./lml-artifact.js";
import { ParseError, Profile, validateProfileEntries, type Instance } from "./index.js";

export { LML_ARTIFACT } from "./lml-artifact.js";
export const LML_ARTIFACT_CHECKSUM = "sha256:9ee1ece53ac8b405c6f21fa2c801a976ebcfefbbb46003a2ffbab5cb5d4c9048";

type Span = { value: string };
type ValueNode =
  | { string: Span }
  | { integer: Span }
  | { symbol: Span }
  | { ref: { symbol: Span } }
  | { prose: Span }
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
  if ("prose" in node) return node.prose.value.replace(/^[{ \n\r\t]+/, "").replace(/[}\s]+$/, "");
  if ("array" in node) return items(node.array).map(mapValue);
  if ("block" in node) {
    const out: Record<string, any> = {};
    for (const entry of items(node.block)) out[entry.attr.key.value] = mapValue(entry.attr as ValueNode);
    return out;
  }
  throw new Error("unreachable LML value kind");
}

/** Map a parsanol `lml` parse tree to the Profile the engine consumes. */
export function profileFromLmlTree(tree: any): Profile {
  const entries: { name: string; type: string; properties: Record<string, any> }[] = [];
  for (const node of items(tree)) {
    const inst = node?.instance;
    if (!inst) throw new ParseError("LML parse tree: expected an instance node");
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
