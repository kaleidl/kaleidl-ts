/**
 * The document helpers shared by the CLI and the MCP server
 * (kaleidl/kaleidl-ts#109, kaleidl/kaleidl-ts#126): a document is JSON
 * in the testsuite vectors' shape — a `root` element (or the bare
 * element) carrying id, type, context, definition, number, target and
 * children — and becomes the engine's content tree.
 */
import { Element, ParseError } from "./index.js";

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The root element of a document: `{ root: … }` or the bare element. */
export function documentRoot(document: unknown): Record<string, unknown> {
  if (!isObject(document)) throw new ParseError("a document is a JSON object");
  const root = "root" in document ? document.root : document;
  if (!isObject(root)) throw new ParseError("a document element is a JSON object with a type");
  return root;
}

/** The content tree of a document node. */
export function buildElement(node: unknown): Element {
  if (!isObject(node) || typeof node.type !== "string" || node.type === "") {
    throw new ParseError("a document element is a JSON object with a type");
  }
  return new Element({
    id: typeof node.id === "string" ? node.id : undefined,
    type: node.type,
    context: typeof node.context === "string" ? node.context : undefined,
    definition: typeof node.definition === "string" ? node.definition : undefined,
    number: typeof node.number === "string" ? node.number : undefined,
    target: typeof node.target === "string" ? node.target : undefined,
    children: Array.isArray(node.children) ? node.children.map(buildElement) : [],
  });
}

/** The non-empty element ids of a document tree in document order (the
 * manifest's key order). */
export function walkIds(node: unknown, visit: (id: string) => void): void {
  if (!isObject(node)) return;
  if (typeof node.id === "string" && node.id !== "") visit(node.id);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkIds(child, visit);
  }
}
