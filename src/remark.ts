/**
 * `kaleidl/remark` (kaleidl/kaleidl-ts#125): a remark/unified plugin
 * that numbers Markdown headings, tables and host-typed blocks from a
 * Kaleidl profile and rewrites `#id` links to their reference labels.
 *
 * ESM-only (like `kaleidl/sarif`): the LML realization parses through
 * the Node parsanol runtime (`parsanol`, synchronous wasm init), an
 * ESM-only package; the YAML realization loads through the pure core.
 * No remark or unified dependency — the plugin is a plain mdast
 * transformer over the minimal structural node types declared here, so
 * a host passes any unified/mdast tree it already has.
 *
 * The content tree the transformer builds mirrors the testsuite
 * vectors: a `document` root declaring the profile's root context, each
 * heading declaring the profile context named for its element type
 * (e.g. a `clause` heading declares the `clause` context, opening the
 * scope its descendants — subclauses, tables, figures — resolve within).
 * When the profile names no context for a type, the element declares
 * none and inherits its ancestors' context, exactly as a host document
 * does.
 */
import { PargRuntime } from "parsanol";
import {
  Element,
  Engine,
  loadProfile,
  ParseError,
  Profile,
  ref,
  Resolver,
} from "./index.js";
import { LML_ARTIFACT } from "./lml-artifact.js";
import { profileFromLmlTree } from "./lml.js";

/** The label attached to a numbered mdast node (`node.data.kaleidl`):
 * the assignment form (what the element carries) and the reference form
 * (how other elements cite it). */
export interface KaleidlLabel {
  assignment: string;
  reference: string;
}

/** The mdast `data` fields the plugin reads and writes. */
export interface MdastData {
  hProperties?: Record<string, unknown>;
  kaleidlId?: string;
  kaleidlType?: string;
  kaleidl?: KaleidlLabel;
  [key: string]: unknown;
}

/** The subset of an mdast node the plugin walks (minimal structural
 * types — no `mdast`/`unified` dependency). Any extra fields travel
 * through untouched. */
export interface MdastNode {
  type: string;
  depth?: number;
  value?: string;
  url?: string;
  alt?: string;
  children?: MdastNode[];
  data?: MdastData;
  [key: string]: unknown;
}

/** The options of [remarkKaleidl]. */
export interface RemarkKaleidlOptions {
  /** The LML or YAML profile source text. */
  profile: string;
  /** The host vocabulary table passed to the engine (`{key}` tokens). */
  labels?: Record<string, string>;
  /** mdast heading depth 1..6 → content element type. Defaults: depth 1
   * is `clause`, depths 2–6 are `subclause`. */
  headingTypes?: Record<number, string>;
  /** Prefix each labeled heading's text with its assignment label
   * (`"<assignment> "`). Default true. */
  prefixHeadings?: boolean;
  /** Replace the children of `link` nodes whose `#id` url points at a
   * labeled element with its reference label. Default true. */
  rewriteLinks?: boolean;
  /** Include mdast `table` nodes as `table` elements. Default true. */
  numberTables?: boolean;
}

/** The remark/unified transformer: takes the mdast tree, mutates it in
 * place and returns it. */
export type RemarkKaleidlTransformer = (tree: MdastNode) => MdastNode;

// Inline (phrasing) mdast node types: never content elements, even when
// they carry `data.kaleidlType` (the option names block nodes).
const INLINE_TYPES = new Set([
  "text",
  "emphasis",
  "strong",
  "inlineCode",
  "delete",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "footnoteReference",
  "break",
  "inlineMath",
]);

// Block containers whose children are separate blocks: joining their
// text parts with a space keeps words apart. Inline containers join
// directly (their text nodes already carry the spacing).
const BLOCK_CONTAINERS = new Set([
  "root",
  "blockquote",
  "list",
  "listItem",
  "footnoteDefinition",
  "table",
  "tableRow",
  "tableCell",
]);

let lmlRuntime: PargRuntime | null = null;

/**
 * Whether a profile source is the YAML realization: the first
 * meaningful line (skipping blank lines, `#` comments and a `---`
 * document start) is a mapping (`{`), `schema:` or `instances:`.
 * Everything else is LML (`instance …`, `LabelStyle "…" {`, `import`,
 * `override`, ...).
 */
function looksLikeYaml(source: string): boolean {
  for (const raw of source.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line === "---" || line === "...") continue;
    return line.startsWith("{") || /^(schema|instances)\s*:/.test(line);
  }
  return false;
}

/** Loads a profile from LML or YAML source text, synchronously. LML
 * parses through the Node parsanol runtime (synchronous wasm init, one
 * shared runtime for every profile in the process); YAML through the
 * pure core's [loadProfile]. */
function loadProfileSource(source: string): Profile {
  if (looksLikeYaml(source)) return loadProfile(source);
  if (lmlRuntime === null) lmlRuntime = new PargRuntime(LML_ARTIFACT);
  let tree: unknown;
  try {
    tree = lmlRuntime.parseShape(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ParseError(`LML profile parse failed: ${message}`);
  }
  return profileFromLmlTree(tree);
}

interface ContextPicker {
  /** The document root context, or null when the profile declares none. */
  root: string | null;
  /** The context a `type` element declares when its enclosing scope is
   * `parent` (a context instance name), or null when the profile names
   * no context for the type. */
  pick(type: string, parent: string | null): string | null;
}

/// The profile's contexts indexed by instance name: the label each
/// context declares (`properties.name`) and its parent context
/// (`properties.parent`). The context named for a type opens that type's
/// scope (MN 112's host-tree convention: a clause declares the clause
/// context, and its labeller lives in the parent context); an element
/// whose type has no named context inherits its ancestors' context.
function contextPicker(profile: Profile): ContextPicker {
  const names = profile.contextNames;
  const parentOf = new Map<string, string | null>();
  const labelOf = new Map<string, string>();
  for (const name of names) {
    const context = profile.context(name);
    const parent = context ? ref(context, "parent") : "";
    parentOf.set(name, parent === "" ? null : parent);
    const label = context?.properties?.name;
    labelOf.set(name, label === undefined || label === null ? "" : String(label));
  }
  const chainOf = (name: string): string[] => {
    const chain = [name];
    let current = parentOf.get(name) ?? null;
    while (current !== null && !chain.includes(current)) {
      chain.push(current);
      current = parentOf.get(current) ?? null;
    }
    return chain;
  };
  const roots = names.filter((name) => parentOf.get(name) === null);
  const root = roots.find((name) => labelOf.get(name) === "document") ?? roots[0] ?? null;
  const pick = (type: string, parent: string | null): string | null => {
    const candidates = names.filter((name) => labelOf.get(name) === type);
    if (candidates.length === 0) return null;
    if (parent !== null) {
      const direct = candidates.find((name) => chainOf(name).includes(parent));
      if (direct !== undefined) return direct;
      const parentRoot = chainOf(parent).at(-1);
      const sibling = candidates.find((name) => chainOf(name).at(-1) === parentRoot);
      if (sibling !== undefined) return sibling;
    }
    return candidates[0];
  };
  return { root, pick };
}

function explicitIdOf(node: MdastNode): string | undefined {
  const property = node.data?.hProperties?.id;
  if (typeof property === "string" && property !== "") return property;
  const field = node.data?.kaleidlId;
  if (typeof field === "string" && field !== "") return field;
  return undefined;
}

/** The text of a node: its `value`, an image's `alt`, or its children's
 * text (inline children joined directly, block children by a space). */
function nodeText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value;
  if (node.type === "image") return typeof node.alt === "string" ? node.alt : "";
  const children = node.children ?? [];
  const joiner = BLOCK_CONTAINERS.has(node.type) ? " " : "";
  return children
    .map(nodeText)
    .filter((part) => part !== "")
    .join(joiner);
}

/** Lowercase, runs of non-alphanumerics → `-`, trimmed. Unicode letters
 * and digits count as alphanumerics. */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

function uniqueId(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}-${n}`)) n += 1;
  const id = `${base}-${n}`;
  used.add(id);
  return id;
}

function isBlockElementNode(node: MdastNode, numberTables: boolean): boolean {
  if (node.type === "heading") return true;
  if (INLINE_TYPES.has(node.type)) return false;
  if (typeof node.data?.kaleidlType === "string" && node.data.kaleidlType !== "") return true;
  return numberTables && node.type === "table";
}

function prefixHeading(node: MdastNode, assignment: string): void {
  const children = node.children ?? (node.children = []);
  const prefix = `${assignment} `;
  const first = children[0];
  if (first !== undefined && first.type === "text") {
    first.value = `${prefix}${first.value ?? ""}`;
  } else {
    children.unshift({ type: "text", value: prefix });
  }
}

function rewriteLinksIn(node: MdastNode, references: Map<string, string>): void {
  if (node.type === "link" && typeof node.url === "string" && node.url.startsWith("#")) {
    const raw = node.url.slice(1);
    let reference = references.get(raw);
    if (reference === undefined) {
      try {
        const decoded = decodeURIComponent(raw);
        if (decoded !== raw) reference = references.get(decoded);
      } catch {
        // a malformed percent-escape names no element
      }
    }
    if (reference !== undefined) {
      node.children = [{ type: "text", value: reference }];
    }
  }
  for (const child of node.children ?? []) rewriteLinksIn(child, references);
}

interface ElementRecord {
  node: MdastNode;
  element: Element;
  heading: boolean;
}

interface OutlineFrame {
  depth: number;
  element: Element;
  scope: string | null;
}

/**
 * The remark/unified plugin factory: `remarkKaleidl(options)` loads the
 * profile once and returns the transformer `(tree) => tree`.
 *
 * Numbering:
 * - each `heading` becomes an element of the type from `headingTypes`
 *   (default: depth 1 `clause`, depths 2–6 `subclause`; a heading's own
 *   `data.kaleidlType` overrides); headings nest under the nearest
 *   preceding heading of lower depth (a skipped level is allowed);
 * - with `numberTables` (default true), each `table` becomes a `table`
 *   element; any non-inline node carrying `data.kaleidlType` becomes an
 *   element of that type;
 * - element ids: the node's explicit `data.hProperties.id` or
 *   `data.kaleidlId`, else a slug of its text for a heading or typed
 *   block, or `table-<n>` (the table's document-order ordinal) for a
 *   table; colliding ids get `-2`, `-3`, … in document order. A slug
 *   that comes out empty falls back to `<type>-<n>`.
 *
 * Labels (from the engine):
 * - every labeled element's node gets
 *   `data.kaleidl = { assignment, reference }`;
 * - a labeled heading's text is prefixed with `"<assignment> "` (a text
 *   node is inserted at the start when the first child is not text)
 *   unless `prefixHeadings` is false;
 * - with `rewriteLinks` (default true), every `link` node whose url is
 *   `#<id>` of a labeled element gets its children replaced by a single
 *   text node carrying the element's `reference` label; links to unknown
 *   or unlabeled ids are left untouched.
 */
export function remarkKaleidl(options: RemarkKaleidlOptions): RemarkKaleidlTransformer {
  if (options === null || options === undefined || typeof options.profile !== "string") {
    throw new ParseError(
      "remarkKaleidl: options.profile must be the LML or YAML profile source text",
    );
  }
  const profile = loadProfileSource(options.profile);
  const resolver = new Resolver(profile);
  const contexts = contextPicker(profile);
  const labels = options.labels ?? {};
  const headingTypes = options.headingTypes ?? {};
  const prefixHeadings = options.prefixHeadings !== false;
  const rewriteLinks = options.rewriteLinks !== false;
  const numberTables = options.numberTables !== false;

  return (tree: MdastNode): MdastNode => {
    const root = new Element({ type: "document", id: "", context: contexts.root, children: [] });
    const usedIds = new Set<string>();
    // Explicit ids are reserved in a first pass so generated slugs never
    // take them (an explicit id stays verbatim) and duplicates get the
    // collision suffix in document order.
    const explicitIds = new Map<MdastNode, string>();
    const reserve = (node: MdastNode): void => {
      if (isBlockElementNode(node, numberTables)) {
        const explicit = explicitIdOf(node);
        if (explicit !== undefined) explicitIds.set(node, uniqueId(explicit, usedIds));
      }
      for (const child of node.children ?? []) reserve(child);
    };
    reserve(tree);

    const records: ElementRecord[] = [];
    const stack: OutlineFrame[] = [];
    const fallbackOrdinals = new Map<string, number>();
    let tableOrdinal = 0;

    const fallbackId = (type: string): string => {
      const n = (fallbackOrdinals.get(type) ?? 0) + 1;
      fallbackOrdinals.set(type, n);
      return uniqueId(`${type}-${n}`, usedIds);
    };

    const walk = (node: MdastNode): void => {
      if (node === null || typeof node !== "object") return;
      if (node.type === "root") {
        for (const child of node.children ?? []) walk(child);
        return;
      }
      if (node.type === "heading") {
        const depth =
          typeof node.depth === "number" && node.depth >= 1 ? node.depth : 1;
        const override = node.data?.kaleidlType;
        const type =
          typeof override === "string" && override !== ""
            ? override
            : typeof headingTypes[depth] === "string" && headingTypes[depth] !== ""
              ? headingTypes[depth]
              : depth === 1
                ? "clause"
                : "subclause";
        while (stack.length > 0 && stack[stack.length - 1].depth >= depth) stack.pop();
        const parentScope =
          stack.length > 0 ? stack[stack.length - 1].scope : contexts.root;
        const declared = contexts.pick(type, parentScope);
        const id =
          explicitIds.get(node) ?? slugId(node, type, fallbackId, usedIds);
        const element = new Element({ type, id, context: declared });
        const parent = stack.length > 0 ? stack[stack.length - 1].element : root;
        parent.addChild(element);
        records.push({ node, element, heading: true });
        stack.push({ depth, element, scope: declared ?? parentScope });
        // Heading children are inline phrasing: nothing below to number.
        return;
      }
      if (INLINE_TYPES.has(node.type)) return;
      const typed = typeof node.data?.kaleidlType === "string" && node.data.kaleidlType !== ""
        ? node.data.kaleidlType
        : undefined;
      const isTable = node.type === "table" && (numberTables || typed !== undefined);
      const type = typed ?? (isTable ? "table" : undefined);
      if (type !== undefined) {
        const parentScope =
          stack.length > 0 ? stack[stack.length - 1].scope : contexts.root;
        const declared = contexts.pick(type, parentScope);
        let id: string;
        if (node.type === "table") {
          tableOrdinal += 1;
          id = explicitIds.get(node) ?? uniqueId(`table-${tableOrdinal}`, usedIds);
        } else {
          id = explicitIds.get(node) ?? slugId(node, type, fallbackId, usedIds);
        }
        const element = new Element({ type, id, context: declared });
        const parent = stack.length > 0 ? stack[stack.length - 1].element : root;
        parent.addChild(element);
        records.push({ node, element, heading: false });
      }
      for (const child of node.children ?? []) walk(child);
    };
    walk(tree);

    const result = new Engine(resolver, labels).label(root).result;
    const references = new Map<string, string>();
    for (const record of records) {
      const label = result.labelFor(record.element);
      if (label === null) continue;
      const data = record.node.data ?? (record.node.data = {});
      data.kaleidl = { assignment: label.value, reference: label.reference };
      if (record.heading && prefixHeadings) prefixHeading(record.node, label.value);
      if (record.element.id !== "") references.set(record.element.id, label.reference);
    }
    if (rewriteLinks) rewriteLinksIn(tree, references);
    return tree;
  };
}

function slugId(
  node: MdastNode,
  type: string,
  fallbackId: (type: string) => string,
  used: Set<string>,
): string {
  const slug = slugify(nodeText(node));
  return slug === "" ? fallbackId(type) : uniqueId(slug, used);
}
