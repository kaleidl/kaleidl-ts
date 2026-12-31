/**
 * kaleidl — MN 112 labeling engine (TypeScript port of the Ruby kaleidl
 * reference). Conformance contract: kaleidl/kaleidl-testsuite.
 *
 * Faithful port of Kaleidl::Runtime::Engine: the element's label resolves
 * through the association chain (declared context first, then ancestors
 * nearest-first; contexts that bind no labeller for the type are
 * skipped — they scope but do not label), counters are scoped by the
 * declaring carrier element and restart per hierarchical scope, %pn
 * chains through the labeller parent tree with an element-type
 * fallback, and templates render %n, %pn, %parent, %self with {key}
 * vocabulary tokens resolved through the host labels dictionary and
 * the English default vocabulary.
 *
 * The additive surface mirrors the gem's public API
 * (docs/api-parity.md): the full Label fields captured during the walk
 * and the Runtime::Result they collect (result.labelsByElementId,
 * labelFor/localFor/globalFor, manifest/manifestJson/manifestJsonLd),
 * Profile's named instance tables
 * (labeller/labellerById/context/template/sequence and the four name
 * listings), the public sequence evaluator Sequences.value_for with
 * the default registry (valueFor/lookupSequence/DEFAULT_SEQUENCES),
 * and the ContentElement builder (definition, addChild, depth-first
 * iteration).
 */
import * as yaml from "js-yaml";
import type { Classification, Diagnostic, Fix, Level, LogEvent } from "precono";
import { BUILTINS_DATA } from "./builtins-data.js";
import { CONVENTIONS_DATA } from "./conventions-data.js";
import { FLAVORS_DATA } from "./flavors-data.js";
import type { DocumentFinding, Finding } from "./lint.js";

export interface Instance {
  name: string;
  type: string;
  properties: Record<string, any>;
}

/**
 * A loaded LADL profile (lib/kaleidl/profile.rb): the instance table
 * keyed by instance name, with the named lookups and listings over it
 * (Profile#labeller / #labeller_by_id / #context / #template /
 * #sequence and the four name listings). The gem keeps a table per
 * kind; the port indexes the one instances table by `type`. The gem's
 * separate `style` reader is a conscious delta: the LabelStyle
 * instance travels in `instances` like every other kind.
 */
export class Profile {
  readonly instances: Record<string, Instance>;

  constructor(instances: Record<string, Instance>) {
    this.instances = instances;
  }

  labeller(name: string): Instance | null {
    return this.typed(name, "Labeller");
  }

  // The labeller instance carrying the given model id
  // (Profile#labeller_by_id).
  labellerById(id: string): Instance | null {
    for (const instance of Object.values(this.instances)) {
      if (instance.type === "Labeller" && instance.properties?.id === id) {
        return instance;
      }
    }
    return null;
  }

  context(name: string): Instance | null {
    return this.typed(name, "LabelContext");
  }

  template(name: string): Instance | null {
    return this.typed(name, "LabelTemplate");
  }

  sequence(name: string): Instance | null {
    const instance = this.instances[name];
    if (!instance) return null;
    return instance.type === "NumericSequence" ||
      instance.type === "CharacterSequence"
      ? instance
      : null;
  }

  /** The profile's LabelStyle instance (the gem's Profile#style). */
  get style(): Instance | null {
    for (const instance of Object.values(this.instances)) {
      if (instance.type === "LabelStyle") return instance;
    }
    return null;
  }

  /** A ContentElement instance by name (the gem's Profile#element). */
  element(name: string): Instance | null {
    return this.typed(name, "ContentElement");
  }

  /** A Label instance by name (the gem's Profile#label). */
  label(name: string): Instance | null {
    return this.typed(name, "Label");
  }

  get labellerNames(): string[] {
    return this.namesOfType("Labeller");
  }

  get contextNames(): string[] {
    return this.namesOfType("LabelContext");
  }

  get templateNames(): string[] {
    return this.namesOfType("LabelTemplate");
  }

  get sequenceNames(): string[] {
    return Object.keys(this.instances).filter((name) => {
      const type = this.instances[name]?.type;
      return type === "NumericSequence" || type === "CharacterSequence";
    });
  }

  private typed(name: string, type: string): Instance | null {
    const instance = this.instances[name];
    return instance && instance.type === type ? instance : null;
  }

  private namesOfType(type: string): string[] {
    return Object.keys(this.instances).filter(
      (name) => this.instances[name]?.type === type,
    );
  }
}

/**
 * MN 112 "ContentElement" (lib/kaleidl/content_element.rb) — a content
 * element in an information container that can potentially hold a
 * LabelContext. Elements form the content tree. `context` (the gem's
 * `label_context`) names the LabelContext that scopes the element's
 * descendants: the scoping structure is DECLARED by the host as part
 * of the content tree — the engine never infers it.
 */
export class Element {
  type: string;
  id: string;
  context?: string | null;
  children: Element[];
  definition?: string | null;
  /**
   * An explicit number the host sets on the element (an author's
   * `number="3bis"` or `number="0"`). When present the engine uses
   * it verbatim as the element's sequence value and `%n` in
   * templates, and chains it into the descendants' hierarchical
   * labels. An all-digit number also moves the element's counter, so
   * the next sibling follows on from it; any other leaves it where
   * it was.
   */
  number?: string | null;
  /**
   * The element's `target` id — the id of another element of the same
   * content tree whose label the `%target…` placeholders render
   * (kaleidl/kaleidl-rs#103).
   */
  target?: string | null;

  constructor(init?: Partial<Element> & { labelContext?: string | null }) {
    this.type = init?.type ?? "";
    this.id = init?.id ?? "";
    this.context = init?.context ?? init?.labelContext ?? null;
    this.children = init?.children ?? [];
    this.definition = init?.definition ?? null;
    this.number = init?.number ?? null;
    this.target = init?.target ?? null;
  }

  /** The gem's `label_context` name for the declared association. */
  get labelContext(): string | null | undefined {
    return this.context;
  }

  set labelContext(value: string | null | undefined) {
    this.context = value;
  }

  // ContentElement#add_child: appends the child and returns it.
  addChild(child: Element): Element {
    this.children.push(child);
    return child;
  }

  // ContentElement#each: depth-first enumeration of the subtree
  // rooted at this element.
  *[Symbol.iterator](): Generator<Element> {
    yield this;
    for (const child of this.children) yield* child;
  }
}

/**
 * MN 112 "Label" (lib/kaleidl/label.rb) — a machine-readable label
 * assigned to a content element. `value` is the rendered local label
 * (the assignment form) and `reference` the rendered global label (the
 * reference form); the remaining fields are the intermediate values
 * the engine captured while resolving the walk. A conscious delta: no
 * runtime `element` backref — the element belongs to the host content
 * tree, and Result keys the identity lookups itself.
 */
export interface Label {
  value: string;
  reference: string;
  /** The ancestor-chain path (parents nearest-out), each join using the
   *  ancestor labeller's hierarchical_separator (default "."). */
  hierarchical?: string | null;
  /** The resolved sequence value at the element's position. */
  sequenceValue?: string | null;
  /** The 1-based position of the element in its context; undefined
   *  for an element carrying an explicit number (it takes no
   *  sequence position). */
  position?: number;
  /** The model id of the labeller that produced this label. */
  labellerId?: string | null;
  /** The id of the labeled content element (the gem's content_element). */
  contentElement?: string | null;
  /** The element's anchor: the labeller's `anchor` pattern rendered and
   *  made unique across the document (kaleidl/kaleidl-rs#136); null when
   *  the labeller declares no anchor or it renders empty. */
  anchor?: string | null;
}

/**
 * One label's explainable-labels record (kaleidl/kaleidl-rs#85): the
 * full provenance as the wire-shaped object the core's `manifest` bin
 * prints — `assignment` (the label's `value`), `reference`,
 * `hierarchical` (the ancestor-chain path), `sequence_value`,
 * `position`, `labeller_id` and `anchor`, null when absent.
 */
export interface ManifestEntry {
  assignment: string;
  reference: string;
  hierarchical: string | null;
  sequence_value: string | null;
  position: number | null;
  labeller_id: string | null;
  anchor: string | null;
}

// A label's manifest record; the key order is the core's.
export function labelManifest(label: Label): ManifestEntry {
  return {
    assignment: label.value,
    reference: label.reference,
    hierarchical: label.hierarchical ?? null,
    sequence_value: label.sequenceValue ?? null,
    position: label.position ?? null,
    labeller_id: label.labellerId ?? null,
    anchor: label.anchor ?? null,
  };
}

/**
 * One labeled element's JSON-LD record (kaleidl-label-manifest-jsonld/1,
 * kaleidl/kaleidl-ts#155): a `ManifestEntry` carrying its `@type` and the
 * element id it belongs to, in the fixed key order of the format.
 */
export interface LabelManifestJsonLdEntry {
  "@type": "ElementLabel";
  element: string;
  assignment: string;
  reference: string;
  hierarchical: string | null;
  sequence_value: string | null;
  position: number | null;
  labeller_id: string | null;
  anchor: string | null;
}

/**
 * The JSON-LD projection of the label manifest
 * (kaleidl-label-manifest-jsonld/1, kaleidl/kaleidl-ts#155): the
 * manifest's records as an `ElementLabel` list under the fixed envelope,
 * key order included, for standards-as-data addressing (`anchor` doubles
 * as a fragment identifier). Derived only — it adds no labeling
 * semantics.
 */
export interface LabelManifestJsonLd {
  "@context": {
    "@vocab": "https://www.kaleidl.org/ns#";
    labels: { "@container": "@list" };
  };
  "@type": "LabelManifest";
  schema: "kaleidl-label-manifest-jsonld/1";
  labels: LabelManifestJsonLdEntry[];
}

/**
 * One element's rendering failure in an error-tolerant labeling run
 * (kaleidl/kaleidl-rs#136): `element` is the element's id (null when it
 * has none), `code` the `KALEIDL_*` error code and `message` the error's
 * message.
 */
export interface LabelError {
  element: string | null;
  code: string;
  message: string;
}

/**
 * The output of [Engine.labelReport] (kaleidl/kaleidl-rs#136): the
 * labels of every element that rendered (`result`) and the per-element
 * failures (`errors`), in document order.
 */
export interface LabelReport {
  result: Result;
  errors: LabelError[];
}

// Error taxonomy mirroring Kaleidl::Error and its subclasses
// (lib/kaleidl/errors.rb): every LADL failure derives from the common
// base, so callers can catch the family or discriminate the kind.
export class KaleidlError extends Error {
  /** This failure as a Precono `Diagnostic` ([diagnosticFor]),
   * kaleidl/kaleidl-ts#102. */
  get diagnostic(): Diagnostic {
    return diagnosticFor(this);
  }
}
export class ParseError extends KaleidlError {}
export class ResolutionError extends KaleidlError {}

// ---------------------------------------------------------------------------
// Built-in profile catalogues (kaleidl/kaleidl-testsuite#121,
// kaleidl/kaleidl-testsuite#133): the convention profile library and the
// Metanorma flavor profile corpus, embedded verbatim from the testsuite's
// data/conventions.json (kaleidl-conventions/1) and data/flavors.json
// (kaleidl-flavors/1) and generated into conventions-data.ts /
// flavors-data.ts by scripts/sync-conventions.mjs / sync-flavors.mjs.
// The accessors hand out frozen arrays of frozen records, so a caller
// cannot mutate the embedded catalogue.
// ---------------------------------------------------------------------------

/** The schema tag the convention profile catalogue carries. */
export const CONVENTIONS_SCHEMA = "kaleidl-conventions/1";

/** One convention profile from the built-in convention library: its
 * catalogue `id`, `title` and `description`, and the profile source in
 * both realizations — `lml` (the source of truth) and `yaml` (the
 * realization deriving the same instance data). */
export interface Convention {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly lml: string;
  readonly yaml: string;
}

/** The schema tag the Metanorma flavor profile catalogue carries. */
export const FLAVORS_SCHEMA = "kaleidl-flavors/1";

/** One Metanorma flavor profile from the built-in flavor corpus: its
 * catalogue `id`, `title` and `description`, and the profile source in
 * both realizations — `lml` (the source of truth) and `yaml` (the
 * realization deriving the same instance data). */
export interface Flavor {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly lml: string;
  readonly yaml: string;
}

/** The five catalogue fields of one profile record, frozen: the
 * catalogue's extra metadata (a flavor's upstream/home provenance) stays
 * in the data module and out of the library record. */
function frozenProfileRecord(entry: Convention): Convention {
  return Object.freeze({
    id: entry.id,
    title: entry.title,
    description: entry.description,
    lml: entry.lml,
    yaml: entry.yaml,
  });
}

const CONVENTIONS: readonly Convention[] = (() => {
  const data = CONVENTIONS_DATA as { schema: unknown; conventions: Convention[] };
  if (data.schema !== CONVENTIONS_SCHEMA) {
    throw new KaleidlError(
      `conventions: unsupported catalogue schema ${JSON.stringify(data.schema)} (want ${JSON.stringify(CONVENTIONS_SCHEMA)})`,
    );
  }
  return Object.freeze(data.conventions.map(frozenProfileRecord));
})();

const CONVENTIONS_BY_ID: ReadonlyMap<string, Convention> = new Map(
  CONVENTIONS.map((entry) => [entry.id, entry]),
);

const FLAVORS: readonly Flavor[] = (() => {
  const data = FLAVORS_DATA as { schema: unknown; flavors: Convention[] };
  if (data.schema !== FLAVORS_SCHEMA) {
    throw new KaleidlError(
      `flavors: unsupported catalogue schema ${JSON.stringify(data.schema)} (want ${JSON.stringify(FLAVORS_SCHEMA)})`,
    );
  }
  return Object.freeze(data.flavors.map(frozenProfileRecord));
})();

const FLAVORS_BY_ID: ReadonlyMap<string, Flavor> = new Map(
  FLAVORS.map((entry) => [entry.id, entry]),
);

/** The convention profile library (kaleidl/kaleidl-testsuite#121):
 * ready-made profiles for common document conventions —
 * `ietf-rfc`, `ieee-sa`, `legal`, `patents`, `academic`, `book` and
 * `markdown-docs` — in catalogue order, as a frozen array of frozen
 * [Convention] records. */
export function conventions(): readonly Convention[] {
  return CONVENTIONS;
}

/** The convention with the given `id`, or `undefined`. */
export function convention(id: string): Convention | undefined {
  return CONVENTIONS_BY_ID.get(id);
}

/** The Metanorma flavor profile corpus (kaleidl/kaleidl-testsuite#133):
 * the 36 real flavor profiles (`bipm`, `bsh`, `bsi`, … `wmo`) in stable
 * id order, as a frozen array of frozen [Flavor] records. */
export function flavors(): readonly Flavor[] {
  return FLAVORS;
}

/** The flavor with the given `id`, or `undefined`. */
export function flavor(id: string): Flavor | undefined {
  return FLAVORS_BY_ID.get(id);
}


const BUILTINS = BUILTINS_DATA as {
  profile_schema: string;
  profile_instance_types: string[];
  formats: Record<string, any>;
  sequences: Record<string, { type: string; properties: Record<string, any> }>;
  label_vocabulary: Record<string, string>;
};

export const LABEL_VOCABULARY: Record<string, string> = BUILTINS.label_vocabulary;

export function ref(instance: Instance, key: string): string {
  const value = instance.properties?.[key];
  if (value == null) return "";
  return typeof value === "object" ? (value.ref ?? "") : String(value);
}

export function refs(instance: Instance, key: string): string[] {
  const value = instance.properties?.[key];
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((v: any) => (typeof v === "object" ? v.ref : String(v)));
}

/// The target placeholder tokens (kaleidl/kaleidl-rs#103): a template
/// reads the label of the element its `target` names. The forms mirror
/// the existing placeholders — `%target` is the target's reference form
/// (as `%parent` is the carrier's global label), `%target_assignment`
/// its assignment form (as `%self` is the element's own assignment),
/// `%target_h` its hierarchical path and `%target_parent` the global
/// label of the target's carrier (the "of Part 2" of a cross-part
/// citation). A rendered token is a marker until the engine's
/// `resolveTargets` substitutes the target's rendered forms once the
/// whole tree is labeled — so forward references resolve.
const TARGET_MARKER_OPEN = "\u0001";
const TARGET_MARKER_SEP = "\u0002";
const TARGET_MARKER_CLOSE = "\u0003";

type TargetForm = "reference" | "assignment" | "hierarchical" | "parent";

const TARGET_TOKENS: Record<string, TargetForm> = {
  "%target_assignment": "assignment",
  "%target_parent": "parent",
  "%target_h": "hierarchical",
  "%target": "reference",
};

function isTargetForm(name: string): name is TargetForm {
  return (
    name === "reference" ||
    name === "assignment" ||
    name === "hierarchical" ||
    name === "parent"
  );
}

function hasTargetMarker(text: string): boolean {
  return text.includes(TARGET_MARKER_OPEN);
}

// The longer target tokens precede `%target` in the alternation.
const PLACEHOLDER =
  /%target_assignment|%target_parent|%target_h|%target|%pn|%parent|%self|%h|%n|\{([A-Za-z][A-Za-z0-9_]*)\}/g;


// Label catalog values are Fluent message patterns (metanorma/
// fluent-min semantics): `{ $var }` placeables bind from the labeller
// bindings, `{ $var -> [key] ... *[other] ... }` selects by exact match,
// `{ message }` references resolve within the catalog (default
// vocabulary + host labels), depth is bounded, and a missing variable
// renders as its own literal `{$name}`.
import { Bundle as RhoellaBundle, parse as rhoellaParse } from "rhoella";

/// The merged label catalog: the host labels over the English default
/// vocabulary. The reserved underscore namespace (`_locale` and
/// friends) is metadata, never a message.
function mergedCatalog(labels: Record<string, string> | undefined): Record<string, string> {
  const merged: Record<string, string> = { ...LABEL_VOCABULARY };
  for (const [key, value] of Object.entries(labels ?? {})) {
    if (isCatalogId(key)) merged[key] = value;
  }
  return merged;
}

/// A catalog id the engines can reference: the `{key}` token alphabet,
/// with no leading underscore.
function isCatalogId(key: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]*$/.test(key);
}

/// The catalog as synthesized FTL (`id = pattern`), the pattern's
/// newlines indented as continuation lines, plus the entry pattern
/// under a reserved id. Deterministic order (sorted ids) so parse
/// behavior cannot depend on object layout.
function catalogSource(labels: Record<string, string> | undefined, entry: string): string {
  const merged = mergedCatalog(labels);
  let source = "";
  for (const id of Object.keys(merged).sort()) {
    source += `${id} = ${merged[id].replace(/\n/g, "\n    ")}\n`;
  }
  source += `kaleidl_entry = ${entry.replace(/\n/g, "\n    ")}\n`;
  return source;
}

/// The catalog contract's profile errors, checked before resolution:
/// an unknown message reference, and a reference cycle. rhoella renders
/// both softly (its Fluent-source fallbacks); MN 112 raises them. The
/// reference sets are rhoella's own (`Message.references()`) — the
/// engine parses, the contract rules.
function checkCatalog(
  entryReferences: string[],
  messages: Map<string, { references(): string[] }>,
): void {
  const stack: string[] = [];
  const visit = (refs: string[]): void => {
    for (const reference of refs) {
      if (stack.length >= 5) {
        throw new ResolutionError("catalog message nesting too deep");
      }
      const message = messages.get(reference);
      if (!message) {
        throw new ResolutionError(
          `catalog message references unknown message ${JSON.stringify(reference)}`,
        );
      }
      if (stack.includes(reference)) {
        throw new ResolutionError(`cyclic catalog message reference: ${reference}`);
      }
      stack.push(reference);
      visit(message.references());
      stack.pop();
    }
  };
  visit(entryReferences);
}

/// Resolve a catalog message (a Fluent pattern: `{ $var }` placeables
/// bound from the bindings, `{ message }` references resolved within
/// the catalog — the default vocabulary plus the host labels, with the
/// reserved `_locale` entry selecting the CLDR plural-category locale).
/// Resolution is the rhoella engine (metanorma/fluent-min): exact
/// selector matches first, then the CLDR cardinal category of an
/// integer value, then the `*` variant; a missing variable renders its
/// own sigil literal.
/* The parsed catalog, memoized by the labels table and the entry
   pattern (kaleidl/kaleidl-rs#96): resolveMessage rebuilt the merged
   vocabulary, synthesized the FTL source and parsed the whole catalog
   for every {key} token of every element — the same tables and the same
   handful of vocabulary entries over and over. The bundle is built and
   checked once per (labels, value) pair and formatted for each call. */
const catalogBundleCache = new Map<string, { bundle: RhoellaBundle }>();
const CATALOG_BUNDLE_CACHE_MAX = 64;

export function resolveMessage(value: string, bindings: Record<string, any>): string {
  const labels: Record<string, string> = {};
  for (const [key, val] of Object.entries(bindings?.labels ?? {})) {
    labels[key] = String(val);
  }
  const locale = labels._locale ?? "en";
  const cacheKey = `${locale}\u0000${JSON.stringify(labels)}\u0000${value}`;
  let cached = catalogBundleCache.get(cacheKey);
  if (cached === undefined) {
    const source = catalogSource(labels, value);
    const parsed = rhoellaParse(source);
    const messages = new Map<string, { references(): string[] }>();
    for (const message of parsed) messages.set(message.id, message);
    const entry = messages.get("kaleidl_entry");
    if (!entry) {
      // The entry pattern parsed as junk: a malformed catalog value is a
      // profile parse error (MN 112 "Error reporting"), never a silent
      // literal.
      throw new ResolutionError("catalog parse failed: malformed Fluent pattern");
    }
    checkCatalog(entry.references(), messages);
    const bundle = new RhoellaBundle({ locale });
    bundle.addResource(source);
    if (catalogBundleCache.size >= CATALOG_BUNDLE_CACHE_MAX) catalogBundleCache.clear();
    cached = { bundle };
    catalogBundleCache.set(cacheKey, cached);
  }
  const rendered = cached.bundle.format("kaleidl_entry", {
    n: bindings?.n ?? "",
    pn: bindings?.pn ?? "",
    parent: bindings?.parent ?? "",
    self: bindings?.self ?? "",
  });
  if (rendered == null) {
    throw new ResolutionError("catalog message renders nothing");
  }
  return rendered;
}


export function render(pattern: string, bindings: Record<string, any>): string {
  return pattern.replace(PLACEHOLDER, (token, key) => {
    if (Object.prototype.hasOwnProperty.call(TARGET_TOKENS, token)) {
      const target = bindings.target;
      if (target == null) {
        throw new ResolutionError(
          `template ${JSON.stringify(bindings.pattern)} uses ${token} ` +
            "but the element has no target",
        );
      }
      return (
        TARGET_MARKER_OPEN +
        TARGET_TOKENS[token] +
        TARGET_MARKER_SEP +
        String(target) +
        TARGET_MARKER_CLOSE
      );
    }
    if (
      token === "%n" || token === "%pn" || token === "%h" ||
      token === "%parent" || token === "%self"
    ) {
      const value = bindings[token.slice(1)];
      if (value == null) {
        if (token === "%parent" || token === "%self") return "";
        throw new ResolutionError(
          `template ${JSON.stringify(bindings.pattern)} uses ${token} ` +
            "but the labeller has no parent labeller bound for this element",
        );
      }
      return String(value);
    }
    const labels = bindings.labels ?? {};
    const value = key in labels ? String(labels[key])
      : key in LABEL_VOCABULARY ? LABEL_VOCABULARY[key] : undefined;
    if (value === undefined) {
      throw new ResolutionError(
        `template ${JSON.stringify(bindings.pattern)} uses {${key}} ` +
          "but the key is in neither the labels dictionary nor the " +
          "default vocabulary",
      );
    }
    return resolveMessage(value, bindings);
  });
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * MN 112 "Validation": a YAML realization may not use aliases.
 * js-yaml resolves aliases while parsing, so the raw source is checked
 * first: an alias (`*name`) is a node token at a node-start position,
 * outside quoted scalars, comments and block scalars.
 */
function rejectYamlAliases(source: string): void {
  let inSingle = false;
  let inDouble = false;
  let blockParentIndent: number | null = null;
  for (const line of source.split("\n")) {
    const trimmed = line.replace(/^ +/, "");
    const indent = line.length - trimmed.length;
    if (blockParentIndent !== null) {
      if (trimmed.replace(/\r$/, "").trim() === "" || indent > blockParentIndent) continue;
      blockParentIndent = null;
    }
    let prevSig: string | null = null;
    let prevWasSpace = true;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (inSingle) {
        if (c === "'") {
          if (line[i + 1] === "'") i += 1;
          else inSingle = false;
        }
        prevSig = "x";
        prevWasSpace = /\s/.test(c);
        continue;
      }
      if (inDouble) {
        if (c === "\\") i += 1;
        else if (c === '"') inDouble = false;
        prevSig = "x";
        prevWasSpace = /\s/.test(c);
        continue;
      }
      if (c === "#" && prevWasSpace) break;
      if (c === "'") {
        inSingle = true;
        prevSig = "x";
        prevWasSpace = false;
        continue;
      }
      if (c === '"') {
        inDouble = true;
        prevSig = "x";
        prevWasSpace = false;
        continue;
      }
      if (c === "*") {
        const next = line[i + 1] ?? "";
        const nextIsName = /[A-Za-z0-9_-]/.test(next);
        const nodeStart =
          prevSig === null ||
          [":", "-", "[", "{", ",", "?"].includes(prevSig);
        if (nextIsName && nodeStart) {
          throw new ParseError("aliases are not allowed in a realization");
        }
      }
      if ((c === "|" || c === ">") && prevSig === ":") {
        blockParentIndent = indent;
        break;
      }
      if (/\s/.test(c)) {
        prevWasSpace = true;
      } else {
        prevSig = c;
        prevWasSpace = false;
      }
    }
  }
}

function collectProfileRefs(value: unknown, instanceName: string, refs: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectProfileRefs(item, instanceName, refs);
    return;
  }
  if (!isPlainObject(value)) return;
  if (Object.prototype.hasOwnProperty.call(value, "ref")) {
    if (Object.keys(value).length !== 1) {
      throw new ParseError(
        `instance ${JSON.stringify(instanceName)} has a ref mapping with keys other than \`ref\``,
      );
    }
    const ref = value.ref;
    if (typeof ref !== "string" || ref === "") {
      throw new ParseError(
        `instance ${JSON.stringify(instanceName)} has a ref mapping whose value is not a string`,
      );
    }
    refs.push(ref);
    return;
  }
  for (const item of Object.values(value)) collectProfileRefs(item, instanceName, refs);
}

/**
 * MN 112 "Validation" over the instance list of a realization: unique
 * names, known model types, well-formed `{ref:}` mappings, and
 * references resolving to a declared instance or a built-in sequence.
 */
export function validateProfileEntries(
  entries: { name: string; type: string; properties: Record<string, any> }[],
): void {
  const seen = new Set<string>();
  const repeated: string[] = [];
  for (const entry of entries) {
    if (seen.has(entry.name) && !repeated.includes(entry.name)) repeated.push(entry.name);
    seen.add(entry.name);
  }
  if (repeated.length) {
    throw new ParseError(`duplicate instance name in profile: ${repeated.join(", ")}`);
  }
  for (const entry of entries) {
    if (!BUILTINS.profile_instance_types.includes(entry.type)) {
      throw new ParseError(
        `instance ${JSON.stringify(entry.name)} realizes unknown model ${JSON.stringify(entry.type)}`,
      );
    }
  }
  const declared = new Set(entries.map((entry) => entry.name));
  for (const entry of entries) {
    const refs: string[] = [];
    collectProfileRefs(entry.properties, entry.name, refs);
    for (const ref of refs) {
      if (
        declared.has(ref) ||
        Object.prototype.hasOwnProperty.call(BUILTIN_SEQUENCE_SPECS, ref)
      ) {
        continue;
      }
      throw new ResolutionError(
        `instance ${JSON.stringify(entry.name)} references undefined instance ${JSON.stringify(ref)}`,
      );
    }
  }
}

export function loadProfile(text: string): Profile {
  rejectYamlAliases(text);
  let data: any;
  try {
    data = yaml.load(text);
  } catch (err: any) {
    throw new ParseError(`YAML profile parse failed: ${err?.message ?? String(err)}`);
  }
  if (!isPlainObject(data)) {
    throw new ParseError(
      "a YAML realization is a mapping with exactly the keys `schema` and `instances`",
    );
  }
  const topKeys = Object.keys(data).sort();
  if (topKeys.length !== 2 || topKeys[0] !== "instances" || topKeys[1] !== "schema") {
    throw new ParseError(
      "a YAML realization is a mapping with exactly the keys `schema` and `instances`",
    );
  }
  if (data.schema !== BUILTINS.profile_schema) {
    throw new ParseError(
      `unsupported schema ${JSON.stringify(data.schema)}; expected ${JSON.stringify(BUILTINS.profile_schema)}`,
    );
  }
  if (!Array.isArray(data.instances)) {
    throw new ParseError("`instances` must be a sequence");
  }
  const entries = data.instances.map((raw: any) => {
    if (!isPlainObject(raw)) {
      throw new ParseError(
        "each instance mapping has exactly the keys `name`, `type` and `properties`",
      );
    }
    const keys = Object.keys(raw).sort();
    if (
      keys.length !== 3 ||
      keys[0] !== "name" ||
      keys[1] !== "properties" ||
      keys[2] !== "type"
    ) {
      throw new ParseError(
        "each instance mapping has exactly the keys `name`, `type` and `properties`",
      );
    }
    if (typeof raw.name !== "string" || raw.name === "") {
      throw new ParseError("instance name must be a non-empty string");
    }
    if (typeof raw.type !== "string" || raw.type === "") {
      throw new ParseError(`instance needs name and type: ${JSON.stringify(raw.name)}`);
    }
    const properties =
      raw.properties === null || raw.properties === undefined ? {} : raw.properties;
    if (!isPlainObject(properties)) {
      throw new ParseError(`instance ${JSON.stringify(raw.name)} properties must be a mapping`);
    }
    return { name: raw.name, type: raw.type, properties };
  });
  validateProfileEntries(entries);
  const instances: Record<string, Instance> = {};
  for (const entry of entries) {
    instances[entry.name] = entry;
  }
  return new Profile(instances);
}

export class SequenceExhaustedError extends KaleidlError {}

/** The schema tag of the compiled-profile form (kaleidl/kaleidl-rs#86). */
export const COMPILED_PROFILE_SCHEMA = "kaleidl-profile-compiled/1";

/**
 * The compiled-profile form of a loaded profile (kaleidl/kaleidl-rs#86,
 * kaleidl/kaleidl-rs#92): the cache envelope the Rust core and the wasm
 * bindings read without the grammar — the same bytes every runtime
 * writes for the same profile.
 */
export function profileToCompiled(profile: Profile): string {
  return JSON.stringify({
    schema: COMPILED_PROFILE_SCHEMA,
    instances: Object.values(profile.instances).map((instance) => ({
      name: instance.name,
      type: instance.type,
      properties: instance.properties,
    })),
  });
}

/**
 * Loads a compiled profile (the inverse of `profileToCompiled`). The
 * loaders' validation applies, so a stale or hand-edited cache never
 * labels differently from its source: a foreign schema tag is a
 * `ParseError`, an unresolved `{ref:}` a `ResolutionError`.
 */
export function loadProfileCompiled(source: string): Profile {
  let data: any;
  try {
    data = JSON.parse(source);
  } catch (err: any) {
    throw new ParseError(`compiled profile parse failed: ${err?.message ?? String(err)}`);
  }
  if (!isPlainObject(data)) {
    throw new ParseError("compiled profile parse failed: expected an object");
  }
  if (data.schema !== COMPILED_PROFILE_SCHEMA) {
    throw new ParseError(
      `unsupported compiled profile schema ${JSON.stringify(data.schema)}; expected ${JSON.stringify(COMPILED_PROFILE_SCHEMA)}`,
    );
  }
  if (!Array.isArray(data.instances)) {
    throw new ParseError("compiled profile parse failed: `instances` must be a sequence");
  }
  const entries = data.instances.map((raw: any) => {
    if (
      !isPlainObject(raw) ||
      typeof raw.name !== "string" ||
      raw.name === "" ||
      typeof raw.type !== "string" ||
      raw.type === ""
    ) {
      throw new ParseError("compiled profile instance must be an object with name and type");
    }
    const properties = raw.properties === null || raw.properties === undefined ? {} : raw.properties;
    if (!isPlainObject(properties)) {
      throw new ParseError(`instance ${JSON.stringify(raw.name)} properties must be a mapping`);
    }
    return { name: raw.name, type: raw.type, properties };
  });
  validateProfileEntries(entries);
  const instances: Record<string, Instance> = {};
  for (const entry of entries) {
    instances[entry.name] = entry;
  }
  return new Profile(instances);
}

// The default sequences required of a LADL-compliant runtime (MN 112
// "NumericSequence") — loaded from the shared builtins.json definitions.
export const BUILTIN_SEQUENCE_SPECS: Record<
  string, { type: string; properties: Record<string, any> }
> = BUILTINS.sequences;

export const DEFAULT_SEQUENCES: Record<string, Instance> = Object.fromEntries(
  Object.entries(BUILTIN_SEQUENCE_SPECS).map(([name, spec]) => [
    name,
    { name, type: spec.type, properties: { ...spec.properties } },
  ]),
);

// Registry.lookup: the default sequence for the given instance name,
// or null.
export function lookupSequence(name: string): Instance | null {
  return DEFAULT_SEQUENCES[name] ?? null;
}

// The NumericSequence#base_sequence resolver: a name → sequence-or-null
// lookup; when omitted, base sequences resolve against the default
// registry only.
export type SequenceLookup = (name: string) => Instance | null;

function bijectiveDigits(number: number, radix: number): number[] {
  const digits: number[] = [];
  let n = number;
  while (n > 0) {
    n -= 1;
    digits.unshift((n % radix) + 1);
    n = Math.floor(n / radix);
  }
  return digits;
}

function configAdditive(number: number, table: any): string {
  let out = "";
  let n = number;
  for (const pair of (table ?? []) as [number, string][]) {
    const value = Number(pair[0]);
    const letters = String(pair[1]);
    while (value > 0 && n >= value) {
      out += letters;
      n -= value;
    }
  }
  return out;
}

function configPositional(zero: number, number: number): string {
  let out = "";
  for (const ch of String(number)) {
    const digit = ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48 : 0;
    out += String.fromCharCode(zero + digit);
  }
  return out;
}

function configEnclosed(fmt: string, spec: any, number: number): string {
  for (const range of (spec.ranges ?? []) as number[][]) {
    const [from, to, base] = range;
    if (number >= from && number <= to) {
      return String.fromCharCode(base + (number - from));
    }
  }
  const fallback = String(spec.fallback_format ?? "decimal");
  let rendered = configFormat(fallback, number);
  if (spec.fallback_template != null) {
    rendered = String(spec.fallback_template).replace("{value}", rendered);
  }
  return rendered;
}

function configCjk(spec: any, number: number): string {
  const units: string[] = spec.units ?? [];
  const markers = [spec.thousand, spec.hundred, spec.ten] as string[];
  const groupMarkers: string[] = spec.groups ?? [];
  const mandatory = Boolean(spec.mandatory_unit_on_tens);
  const zeroOnEmpty = Boolean(spec.zero_on_empty_position);
  const groups: number[] = [];
  let rest = number;
  while (rest > 0) {
    groups.unshift(rest % 10000);
    rest = Math.floor(rest / 10000);
  }
  let out = "";
  let emptyPosition = false;
  for (let index = 0; index < groups.length; index++) {
    const group = groups[index];
    if (group === 0) continue;
    const groupDigits = [
      Math.floor(group / 1000),
      Math.floor(group / 100) % 10,
      Math.floor(group / 10) % 10,
      group % 10,
    ];
    for (let position = 0; position < groupDigits.length; position++) {
      const digit = groupDigits[position];
      if (digit === 0) {
        if (out.length > 0) emptyPosition = true;
        continue;
      }
      if (emptyPosition && zeroOnEmpty) out += units[0] ?? "";
      emptyPosition = false;
      if (position < 3) {
        const dropSingle = position === 2 && !mandatory;
        const prefix = digit === 1 && dropSingle ? "" : (units[digit] ?? "");
        out += `${prefix}${markers[position] ?? ""}`;
      } else {
        out += units[digit] ?? "";
      }
    }
    const groupIndex = groups.length - index - 1;
    if (groupIndex > 0 && groupMarkers.length > 0) {
      out += groupMarkers[Math.min(groupIndex - 1, groupMarkers.length - 1)];
    }
  }
  return out;
}

function configEthiopic(spec: any, number: number): string {
  if (number >= 10_000) return ethiopicMark(number, 10_000, spec.ten_thousand_mark, spec);
  if (number >= 100) return ethiopicMark(number, 100, spec.hundred_mark, spec);
  const units: string[] = spec.units ?? [];
  const tens: string[] = spec.tens ?? [];
  let out = "";
  const t = Math.floor(number / 10);
  if (t > 0) out += tens[t - 1] ?? "";
  const o = number % 10;
  if (o > 0) out += units[o - 1] ?? "";
  return out;
}

function ethiopicMark(number: number, scale: number, mark: string, spec: any): string {
  const count = Math.floor(number / scale);
  let out = "";
  if (count > 1) out += configEthiopic(spec, count);
  out += mark ?? "";
  const rest = number % scale;
  if (rest > 0) out += configEthiopic(spec, rest);
  return out;
}

function configFormat(fmt: string, number: number): string {
  const spec = BUILTINS.formats[fmt];
  if (!spec) throw new ResolutionError(`unknown labeling format: ${JSON.stringify(fmt)}`);
  switch (spec.kind) {
    case "decimal":
      return String(number);
    case "additive": {
      let out = configAdditive(number, spec.table);
      if (spec.lowercase) out = out.toLowerCase();
      return out;
    }
    case "bijective_alpha": {
      const radix = Number(spec.radix ?? 26);
      const first = Number(spec.first ?? 65);
      return bijectiveDigits(number, radix)
        .map((d) => String.fromCharCode(first + d - 1))
        .join("");
    }
    case "positional":
      return configPositional(Number(spec.zero), number);
    case "enclosed":
      return configEnclosed(fmt, spec, number);
    case "cjk":
      return configCjk(spec, number);
    case "ethiopic":
      return configEthiopic(spec, number);
    default:
      throw new ResolutionError(`unknown labeling format: ${JSON.stringify(fmt)}`);
  }
}

// Labeling formats: renders a 1-based numeric value in a particular
// alphanumeric system (MN 112 "labeling format"; the gem's
// Sequences::Formatters.format). The rules are data-driven from
// builtins.json's formats section.
export const Formatters = {
  format(fmt: string, number: number): string {
    if (number < 1) {
      throw new ResolutionError(`sequence value must be positive, got ${number}`);
    }
    return configFormat(fmt, number);
  },

  positional(zero: number, number: number): string {
    return configPositional(zero, number);
  },

  additive(number: number, table: [number, string][]): string {
    return configAdditive(number, table);
  },

  roman(number: number): string {
    return Formatters.format("roman_upper", number);
  },

  alpha(number: number): string {
    return Formatters.format("alpha_upper", number);
  },

  eastAsian(fmt: string, number: number): string {
    return configFormat(fmt, number);
  },

  enclosed(codePoint: number): string {
    return String.fromCharCode(codePoint);
  },

  circled(number: number): string {
    return Formatters.format("circled", number);
  },

  parenthesized(number: number): string {
    return Formatters.format("parenthesized", number);
  },

  cjkCircled(number: number): string {
    return Formatters.format("cjk_circled", number);
  },

  ethiopic(number: number): string {
    return Formatters.format("ethiopic", number);
  },

  // Bijective (spreadsheet-style) decomposition of a 1-based number
  // into digits of the given radix.
  digits(number: number, radix: number): number[] {
    return bijectiveDigits(number, radix);
  },
};

// MN 112 Sequence#value_for_position (lib/kaleidl/sequences.rb,
// Sequences.value_for): the value of a sequence model at the given
// 1-based position. `lookup` resolves NumericSequence#base_sequence
// references; when omitted, base sequences resolve against the
// default registry only.
export function valueFor(
  sequence: Instance,
  position: number,
  lookup?: SequenceLookup,
): string {
  if (sequence.type === "NumericSequence") {
    return numericValue(sequence, position, lookup);
  }
  if (sequence.type === "CharacterSequence") {
    return characterValue(sequence, position);
  }
  throw new KaleidlError(`unsupported sequence: ${sequence.type}`);
}

function numericValue(
  sequence: Instance,
  position: number,
  lookup?: SequenceLookup,
): string {
  const initial = sequence.properties.initial_value || 1;
  const increment = sequence.properties.increment || 1;
  const raw = initial + (position - 1) * increment;
  const baseName = ref(sequence, "base_sequence");
  if (baseName) {
    const base = lookup ? lookup(baseName) : lookupSequence(baseName);
    if (!base) {
      throw new ResolutionError(
        `sequence references undefined base sequence ${JSON.stringify(baseName)}`,
      );
    }
    return valueFor(base, raw, lookup);
  }
  const fmt = sequence.properties.format || "decimal";
  const cycleLength = sequence.properties.cycle_length;
  if (Number.isInteger(cycleLength) && cycleLength > 0) {
    return Formatters.digits(raw, cycleLength)
      .map((d) => Formatters.format(fmt, d))
      .join("");
  }
  return Formatters.format(fmt, raw);
}

function characterValue(sequence: Instance, position: number): string {
  const chars: string[] = [...(sequence.properties.characters ?? [])];
  if (!chars.length) {
    throw new SequenceExhaustedError("sequence has no characters");
  }
  const pos = position - 1;
  if (pos >= 0 && pos < chars.length) return chars[pos];
  const size = chars.length;
  const cycle = Math.floor(pos / size);
  const rule = sequence.properties.expansion_rule;
  if (rule === "repeat_label") return chars[pos % size];
  if (rule === "prepend_prefix") {
    const prefixes = prefixesFor(sequence, chars);
    return prefixes[(cycle - 1) % prefixes.length] + chars[pos % size];
  }
  if (rule === "double_character") {
    return chars[pos % size].repeat(cycle + 1);
  }
  if (rule === "append_suffix") {
    const suffixes = prefixesFor(sequence, chars);
    return chars[pos % size] + suffixes[(cycle - 1) % suffixes.length];
  }
  if (rule === "none" || rule == null) {
    throw new SequenceExhaustedError(
      `sequence exhausted at position ${pos + 1} (expansion_rule none)`,
    );
  }
  throw new ResolutionError(
    `unknown expansion_rule: ${JSON.stringify(rule)}`,
  );
}

function prefixesFor(sequence: Instance, chars: string[]): string[] {
  let prefixes = sequence.properties.expansion_prefix ?? [];
  if (typeof prefixes === "string") prefixes = [prefixes];
  prefixes = prefixes.filter((p: string) => p);
  return prefixes.length ? prefixes : chars;
}

const elementIds = new WeakMap<object, number>();
let nextElementId = 1;

function objectId(element: Element): number {
  let id = elementIds.get(element);
  if (id === undefined) {
    id = nextElementId++;
    elementIds.set(element, id);
  }
  return id;
}

export class Resolver {
  profile: Profile;
  private nameOf = new Map<Instance, string>();
  private labellersByContext = new Map<string, Map<string, Instance>>();

  constructor(profile: Profile) {
    this.profile = profile;
    const style = profile.style;
    if (style) {
      const missing: string[] = [];
      for (const reference of refs(style, "labellers")) {
        const identifier = reference.startsWith("id:")
          ? reference.slice(3)
          : reference;
        if (!profile.labellerById(identifier) && !profile.labeller(reference)) {
          missing.push(reference);
        }
      }
      for (const reference of refs(style, "contexts")) {
        if (!profile.context(reference)) missing.push(reference);
      }
      for (const reference of refs(style, "templates")) {
        if (!profile.template(reference)) missing.push(reference);
      }
      for (const reference of refs(style, "sequences")) {
        if (!profile.sequence(reference) && !lookupSequence(reference)) {
          missing.push(reference);
        }
      }
      if (missing.length) {
        const styleName =
          typeof style.properties?.name === "string"
            ? style.properties.name
            : style.name;
        throw new ResolutionError(
          `label style ${JSON.stringify(styleName)} references undefined instances: ${missing.join(", ")}`,
        );
      }
    }
    for (const inst of Object.values(profile.instances)) {
      if (inst.type !== "Labeller") continue;
      const context = ref(inst, "context");
      if (!context) {
        throw new ResolutionError(`labeller ${inst.name} declares no context`);
      }
      if (!profile.context(context)) {
        throw new ResolutionError(
          `labeller ${inst.name} references undefined context ${JSON.stringify(context)}`,
        );
      }
      this.nameOf.set(inst, inst.name);
      if (!this.labellersByContext.has(context)) {
        this.labellersByContext.set(context, new Map());
      }
      this.labellersByContext
        .get(context)!.set(inst.properties?.type, inst);
    }
  }

  contextName(instanceName: string): string | null {
    const context = this.profile.context(instanceName);
    if (!context) return null;
    const name = context.properties?.name;
    return name == null ? null : String(name);
  }

  contextsWithParent(instanceName: string): string[] {
    return this.profile.contextNames.filter((name) => {
      const context = this.profile.context(name);
      return context != null && ref(context, "parent") === instanceName;
    });
  }

  contextsNamed(elementType: string): string[] {
    return this.profile.contextNames.filter(
      (name) => this.contextName(name) === elementType,
    );
  }

  lookupSequence(name: string): Instance | null {
    return this.profile.sequence(name) ?? DEFAULT_SEQUENCES[name] ?? null;
  }

  sequenceValue(sequenceName: string, position: number): string | null {
    if (!sequenceName) return null;
    const sequence = this.lookupSequence(sequenceName);
    if (!sequence) {
      throw new ResolutionError(
        `undefined sequence: ${JSON.stringify(sequenceName)}`,
      );
    }
    return valueFor(sequence, position, (name) => this.lookupSequence(name));
  }

  descendantLabeller(ancestorName: string, labellerName: string): boolean {
    return (
      labellerName !== ancestorName &&
      this.ancestorChain(labellerName).includes(ancestorName)
    );
  }

  parentLabellerName(labeller: Instance): string | null {
    return ref(labeller, "parent") || null;
  }

  labellerForContext(context: string, elementType: string): Instance | null {
    return this.labellersByContext.get(context)?.get(elementType) ?? null;
  }

  instanceNameOf(labeller: Instance): string {
    return this.nameOf.get(labeller)!;
  }

  ancestorChain(labellerName: string): string[] {
    const chain = [labellerName];
    const seen = new Set([labellerName]);
    let current = labellerName;
    for (;;) {
      const labeller = this.profile.instances[current];
      if (!labeller) break;
      const parent = ref(labeller, "parent");
      if (!parent || seen.has(parent)) break;
      chain.push(parent);
      seen.add(parent);
      current = parent;
    }
    return chain;
  }
}

/**
 * The output of a labeling run (lib/kaleidl/runtime/result.rb): the
 * Label assigned to each content element, in document order, with
 * lookup by element identity.
 */
export class Result {
  private entries: { element: Element | null; label: Label }[] = [];
  private byElement = new WeakMap<Element, Label>();

  // Records a label; the element, when given, keys the identity
  // lookups. Returns the label (Engine#render adds as it renders).
  add(label: Label, element?: Element): Label {
    this.entries.push({ element: element ?? null, label });
    if (element) this.byElement.set(element, label);
    return label;
  }

  // Iterates the labels in document order (the gem's Enumerable).
  *[Symbol.iterator](): Generator<Label> {
    for (const entry of this.entries) yield entry.label;
  }

  get size(): number {
    return this.entries.length;
  }

  // The gem aliases length to size.
  get length(): number {
    return this.entries.length;
  }

  isEmpty(): boolean {
    return this.entries.length === 0;
  }

  // The label for the given content element, or null.
  labelFor(element: Element): Label | null {
    return this.byElement.get(element) ?? null;
  }

  // The rendered local label for the given content element, or null.
  localFor(element: Element): string | null {
    return this.labelFor(element)?.value ?? null;
  }

  // The rendered global label for the given content element, or null.
  globalFor(element: Element): string | null {
    return this.labelFor(element)?.reference ?? null;
  }

  // Labels keyed by the content element id (elements without an id
  // are omitted).
  labelsByElementId(): Record<string, Label> {
    const out: Record<string, Label> = {};
    for (const entry of this.entries) {
      if (entry.element && entry.element.id) out[entry.element.id] = entry.label;
    }
    return out;
  }

  // Anchors keyed by the content element id, in document order
  // (kaleidl/kaleidl-rs#136): elements without an id and elements the
  // run gave no anchor are omitted; a repeated id keeps its first
  // position and takes the last anchor it renders (a label without an
  // anchor leaves an earlier anchor standing).
  anchorsByElementId(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const entry of this.entries) {
      if (!entry.element || !entry.element.id) continue;
      const anchor = entry.label.anchor;
      if (anchor != null) out[entry.element.id] = anchor;
    }
    return out;
  }

  // The label manifest (kaleidl/kaleidl-rs#85): every labeled
  // element's full ManifestEntry keyed by element id, in document
  // order — the provenance behind each label, not only its two
  // rendered forms. Elements without an id are omitted; a repeated id
  // keeps its first position and takes the last label.
  manifest(): Record<string, ManifestEntry> {
    const out: Record<string, ManifestEntry> = {};
    for (const entry of this.entries) {
      if (entry.element && entry.element.id) {
        out[entry.element.id] = labelManifest(entry.label);
      }
    }
    return out;
  }

  // The manifest as pretty-printed JSON with a trailing newline — the
  // text the core's `manifest` bin prints.
  manifestJson(): string {
    return JSON.stringify(this.manifest(), null, 2) + "\n";
  }

  // The label manifest as JSON-LD (kaleidl-label-manifest-jsonld/1,
  // kaleidl/kaleidl-ts#155): one ElementLabel per manifest entry, in the
  // manifest's order and under its rules (elements without an id are
  // omitted; a repeated id keeps its first position and takes the last
  // label). The key order is fixed for byte-for-byte parity.
  manifestJsonLd(): LabelManifestJsonLd {
    const labels: LabelManifestJsonLdEntry[] = [];
    for (const [element, entry] of Object.entries(this.manifest())) {
      labels.push({
        "@type": "ElementLabel",
        element,
        assignment: entry.assignment,
        reference: entry.reference,
        hierarchical: entry.hierarchical,
        sequence_value: entry.sequence_value,
        position: entry.position,
        labeller_id: entry.labeller_id,
        anchor: entry.anchor,
      });
    }
    return {
      "@context": {
        "@vocab": "https://www.kaleidl.org/ns#",
        labels: { "@container": "@list" },
      },
      "@type": "LabelManifest",
      schema: "kaleidl-label-manifest-jsonld/1",
      labels,
    };
  }

  // The JSON-LD manifest as pretty-printed JSON with a trailing newline,
  // like manifestJson().
  manifestJsonLdJson(): string {
    return JSON.stringify(this.manifestJsonLd(), null, 2) + "\n";
  }
}

interface Frame {
  element: Element;
  declared?: string | null;
  entry: Entry | null;
}

interface Entry {
  element: Element;
  etype: string;
  labeller: Instance;
  labellerName: string;
  contextName: string;
  carrierObjectId: number;
  carrierEntry: Entry | null;
  /// The element's `target` id — the element whose label the
  /// `%target…` placeholders render (kaleidl/kaleidl-rs#103).
  target: string | null;
  position: number | null;
  rawValue: string | null;
  parentHier: string | null;
  parentEntry: Entry | null;
  hierarchical: string | null;
  local: string | null;
  global: string | null;
  /// The anchor the labeller's `anchor` pattern rendered to
  /// (kaleidl/kaleidl-rs#136), before document-wide uniqueness
  /// suffixing; null when the labeller declares no anchor or it
  /// rendered empty.
  anchor: string | null;
  /// The hierarchical separator the entry's path was joined with.
  separator: string;
}

/// The labeled tree's mirror (kaleidl/kaleidl-rs#91): what `relabel`
/// reads the ancestor frames off and splices a replacement into.
interface Snapshot {
  element: Element;
  declared: string | null | undefined;
  children: Snapshot[];
}

function snapshotOf(element: Element): Snapshot {
  return {
    element,
    declared: element.context,
    children: (element.children ?? []).map(snapshotOf),
  };
}

/// Lexicographic order of two child-index paths (a proper prefix sorts
/// first) — the document order of the plan.
function comparePaths(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

// MN 112 "Label context condition" (lib/kaleidl/label_context_condition.rb):
// evaluate the element count of like-labeled siblings. The three types
// are the whole family; an unknown type is a profile error and raises
// the base error, never a silent false.
function rubyInspect(value: unknown): string {
  if (value === undefined || value === null) return "nil";
  return JSON.stringify(value);
}

function conditionHolds(condition: any, total: number): boolean {
  switch (condition.type) {
    case "element_count_gt":
      return total > condition.threshold;
    case "element_count_eq":
      return total === condition.threshold;
    case "element_count_lt":
      return total < condition.threshold;
    default:
      throw new KaleidlError(
        `unknown label context condition type: ${rubyInspect(condition.type)}`,
      );
  }
}

function selectTemplate(templates: Instance[], total: number): Instance | null {
  const holding = templates.find(
    (t) => t.properties?.condition && conditionHolds(t.properties.condition, total),
  );
  if (holding) return holding;
  return templates.find((t) => !t.properties?.condition) ?? templates[0] ?? null;
}

/// A labeller's `anchor` pattern (kaleidl/kaleidl-rs#136): a single
/// inline template pattern string, not a LabelTemplate reference; null
/// when the labeller declares none.
function anchorPattern(labeller: Instance): string | null {
  const value = labeller.properties?.anchor;
  if (value == null) return null;
  return typeof value === "string" ? value : String(value);
}

function joinHierarchical(
  parentHier: string | null,
  raw: string | null,
  separator = ".",
): string | null {
  if (parentHier && raw === null) return parentHier;
  if (parentHier === null) return raw;
  return `${parentHier}${separator}${raw}`;
}

/// The document-unique anchor for a rendered anchor string
/// (kaleidl/kaleidl-rs#136): the first occurrence keeps the base form,
/// a later occurrence takes the first unused `base-2`, `base-3`, ...
/// (the set of assigned anchors includes the suffixed forms). An empty
/// (or absent) rendering assigns no anchor.
function uniqueAnchor(base: string | null, assigned: Set<string>): string | null {
  if (base === null || base === "") return null;
  if (!assigned.has(base)) {
    assigned.add(base);
    return base;
  }
  let suffix = 2;
  while (assigned.has(`${base}-${suffix}`)) suffix += 1;
  const unique = `${base}-${suffix}`;
  assigned.add(unique);
  return unique;
}

/// Expands the `%target…` markers of one labeling run against the
/// plan's label map (kaleidl/kaleidl-rs#103): a marker names a target
/// element id and a label form; the form resolves recursively so a
/// target that is itself a reference resolves too. `stack` holds the
/// (entry, form) pair being expanded for cycle detection, `cache` the
/// forms already expanded.
class TargetResolver {
  private cache = new Map<string, string>();
  private stack: string[] = [];

  constructor(
    private readonly byId: Map<string, number>,
    private readonly local: (string | null)[],
    private readonly global: (string | null)[],
    private readonly hierarchical: (string | null)[],
    private readonly carrier: (number | null)[],
  ) {}

  expand(text: string): string {
    if (!hasTargetMarker(text)) return text;
    let out = "";
    let rest = text;
    for (;;) {
      const at = rest.indexOf(TARGET_MARKER_OPEN);
      if (at === -1) break;
      out += rest.slice(0, at);
      const after = rest.slice(at + TARGET_MARKER_OPEN.length);
      const sep = after.indexOf(TARGET_MARKER_SEP);
      if (sep === -1) {
        throw new KaleidlError("malformed target marker in a rendered label");
      }
      const form = after.slice(0, sep);
      if (!isTargetForm(form)) {
        throw new KaleidlError("malformed target marker in a rendered label");
      }
      const afterSep = after.slice(sep + TARGET_MARKER_SEP.length);
      const close = afterSep.indexOf(TARGET_MARKER_CLOSE);
      if (close === -1) {
        throw new KaleidlError("malformed target marker in a rendered label");
      }
      const id = afterSep.slice(0, close);
      out += this.value(id, form);
      rest = afterSep.slice(close + TARGET_MARKER_CLOSE.length);
    }
    out += rest;
    return out;
  }

  private value(id: string, form: TargetForm): string {
    const index = this.byId.get(id);
    if (index === undefined) {
      throw new ResolutionError(
        `target reference names no labeled element: ${JSON.stringify(id)}`,
      );
    }
    const key = `${index} ${form}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    if (this.stack.includes(key)) {
      throw new ResolutionError(
        `cyclic target reference through element ${JSON.stringify(id)}`,
      );
    }
    let raw: string;
    switch (form) {
      case "reference":
        raw = this.global[index] ?? "";
        break;
      case "assignment":
        raw = this.local[index] ?? "";
        break;
      case "hierarchical": {
        const hierarchical = this.hierarchical[index];
        if (hierarchical == null) {
          throw new ResolutionError(
            `template uses %target_h but the target element ${JSON.stringify(id)} ` +
              "has no hierarchical label",
          );
        }
        raw = hierarchical;
        break;
      }
      case "parent": {
        const carrier = this.carrier[index];
        raw = carrier != null ? this.global[carrier] ?? "" : "";
        break;
      }
    }
    this.stack.push(key);
    let expanded: string;
    try {
      expanded = this.expand(raw);
    } finally {
      this.stack.pop();
    }
    this.cache.set(key, expanded);
    return expanded;
  }
}

export class Engine {
  labels = new Map<string, Label>();
  readonly resolved: Resolver;
  private labelsInput: Record<string, string>;
  private plan: Entry[] = [];
  /// The element path of each plan entry (parallel to `plan`): the
  /// range a relabel splices (kaleidl/kaleidl-rs#91).
  private paths: number[][] = [];
  /// The labeled tree's mirror, set by `label` and spliced by
  /// `relabel`; null before the first label.
  private snapshot: Snapshot | null = null;
  /// The last position taken per counter key (an all-digit explicit
  /// number moves it, so the next sibling follows on from it).
  private totals = new Map<string, number>();
  /// Elements labeled per counter key, explicit numbers included:
  /// what the template conditions count.
  private counts = new Map<string, number>();
  private _result = new Result();

  constructor(profile: Profile | Resolver, labels?: Record<string, string>) {
    this.resolved = profile instanceof Resolver ? profile : new Resolver(profile);
    this.labelsInput = labels ?? {};
  }

  // The output of the last labeling run (Engine#result).
  get result(): Result {
    return this._result;
  }

  label(tree: Element): this {
    this.plan = [];
    this.paths = [];
    this.snapshot = snapshotOf(tree);
    this.totals = new Map();
    this.counts = new Map();
    this.labels = new Map();
    this._result = new Result();
    this.walk(tree, [], []);
    this.renderPlan();
    return this;
  }

  /**
   * Error-tolerant labeling (kaleidl/kaleidl-rs#136): the same plan as
   * [label], but a failure while rendering one element is recorded in
   * `errors` and that element omitted from the result instead of
   * aborting the run. A planning (walk/plan) failure yields an empty
   * result and the single planning error. An element whose template
   * depends on a failed element's target fails per element the same way.
   * With no errors the result is identical to `label`.
   */
  labelReport(tree: Element): LabelReport {
    this.plan = [];
    this.paths = [];
    this.snapshot = snapshotOf(tree);
    this.totals = new Map();
    this.counts = new Map();
    this.labels = new Map();
    this._result = new Result();
    try {
      this.walk(tree, [], []);
    } catch (error) {
      this.plan = [];
      this.paths = [];
      this._result = new Result();
      this.labels = new Map();
      return {
        result: this._result,
        errors: [
          { element: null, code: errorCode(error), message: errorMessage(error) },
        ],
      };
    }
    const failed = new Set<number>();
    const errors: [number, LabelError][] = [];
    const failureOf = (index: number, error: unknown): LabelError => ({
      element: this.plan[index].element.id || null,
      code: errorCode(error),
      message: errorMessage(error),
    });
    for (let i = 0; i < this.plan.length; i++) {
      try {
        this.renderEntry(i);
      } catch (error) {
        failed.add(i);
        errors.push([i, failureOf(i, error)]);
        const entry = this.plan[i];
        entry.local = null;
        entry.global = null;
        entry.anchor = null;
      }
    }
    // Target markers (`%target…`, kaleidl/kaleidl-rs#103) resolve
    // against the entries that rendered: a failure is recorded per
    // entry and the entry dropped, iterated to a fixed point so an
    // element depending on a failed element fails the same way
    // (kaleidl/kaleidl-rs#136).
    const local = this.plan.map((entry) => entry.local);
    const global = this.plan.map((entry) => entry.global);
    const anchor = this.plan.map((entry) => entry.anchor);
    const hierarchical = this.plan.map((entry) => entry.hierarchical);
    const indexOf = new Map<Entry, number>();
    this.plan.forEach((entry, index) => indexOf.set(entry, index));
    const carrier = this.plan.map((entry) =>
      entry.carrierEntry ? indexOf.get(entry.carrierEntry) ?? null : null,
    );
    const hasMarkers = this.plan.some(
      (entry, index) =>
        !failed.has(index) &&
        ((local[index] !== null && hasTargetMarker(local[index]!)) ||
          (global[index] !== null && hasTargetMarker(global[index]!)) ||
          (anchor[index] !== null && hasTargetMarker(anchor[index]!))),
    );
    if (hasMarkers) {
      const outcomes: ([string | null, string | null, string | null] | null)[] =
        new Array(this.plan.length).fill(null);
      for (;;) {
        const byId = new Map<string, number>();
        this.plan.forEach((candidate, index) => {
          if (!failed.has(index) && candidate.element.id) {
            byId.set(candidate.element.id, index);
          }
        });
        const resolver = new TargetResolver(byId, local, global, hierarchical, carrier);
        const fresh: [number, unknown][] = [];
        const successes: [
          number,
          [string | null, string | null, string | null],
        ][] = [];
        for (let index = 0; index < this.plan.length; index++) {
          if (failed.has(index)) continue;
          try {
            const localText =
              local[index] !== null && hasTargetMarker(local[index]!)
                ? resolver.expand(local[index]!)
                : local[index];
            const globalText =
              global[index] !== null && hasTargetMarker(global[index]!)
                ? resolver.expand(global[index]!)
                : global[index];
            const anchorText =
              anchor[index] !== null && hasTargetMarker(anchor[index]!)
                ? resolver.expand(anchor[index]!)
                : anchor[index];
            successes.push([index, [localText, globalText, anchorText]]);
          } catch (error) {
            failed.add(index);
            outcomes[index] = null;
            fresh.push([index, error]);
          }
        }
        for (const [index, outcome] of successes) outcomes[index] = outcome;
        if (fresh.length === 0) break;
        for (const [index, error] of fresh) errors.push([index, failureOf(index, error)]);
      }
      for (let index = 0; index < this.plan.length; index++) {
        const entry = this.plan[index];
        const outcome = failed.has(index) ? null : outcomes[index];
        if (outcome === null) {
          entry.local = null;
          entry.global = null;
          entry.anchor = null;
        } else {
          entry.local = outcome[0];
          entry.global = outcome[1];
          entry.anchor = outcome[2];
        }
      }
    }
    this.rebuildResult(failed);
    errors.sort((a, b) => a[0] - b[0]);
    return { result: this._result, errors: errors.map(([, error]) => error) };
  }

  /// Renders every plan entry, substitutes the `%target…` markers and
  /// rebuilds the run's outputs — the core's `render()`.
  private renderPlan(): void {
    for (let i = 0; i < this.plan.length; i++) this.renderEntry(i);
    this.resolveTargets();
    this.rebuildResult();
  }

  /**
   * Re-labels one replaced subtree from the checkpoint the last `label`
   * (or `relabel`) left — the core's `Engine::relabel`
   * (kaleidl/kaleidl-rs#91). `path` is the child-index path of the
   * replaced element from the tree root (`[1, 0]` is the first child of
   * the root's second child) and `subtree` its new content. The rest of
   * the tree is not walked again: the subtree is planned from the
   * counters as they stood at its entry, the counters are replayed over
   * the entries after it, and only the labels that moved are rendered
   * again — `result` then equals a full `label` of the edited tree.
   */
  relabel(path: number[], subtree: Element): this {
    if (!this.snapshot) {
      throw new KaleidlError("relabel requires a completed label()");
    }

    // 1. The ancestor frames, from the snapshot at `path`; a path the
    //    labeled tree does not have is an error.
    const ancestors: Frame[] = [];
    let prefix: number[] = [];
    let node = this.snapshot;
    for (const index of path) {
      ancestors.push({
        element: node.element,
        declared: node.declared,
        entry: this.entryAtPath(prefix),
      });
      const child = node.children[index];
      if (!child) {
        throw new KaleidlError(
          `relabel path ${JSON.stringify(path)} is not in the labeled tree`,
        );
      }
      node = child;
      prefix = [...prefix, index];
    }

    // 2. The plan range the replaced subtree occupies (contiguous: the
    //    plan is in document order, the lexicographic path order).
    const inside = (p: number[]) =>
      p.length >= path.length &&
      path.every((index, i) => p[i] === index);
    let start = 0;
    let hi = this.paths.length;
    while (start < hi) {
      const mid = (start + hi) >> 1;
      if (!inside(this.paths[mid]) && comparePaths(this.paths[mid], path) < 0) {
        start = mid + 1;
      } else {
        hi = mid;
      }
    }
    let end = start;
    while (end < this.paths.length && inside(this.paths[end])) end++;
    const oldRangeLen = end - start;

    // 3. The counter state at the subtree's entry, and the final counts
    //    before the edit.
    const preCounts = new Map<string, number>();
    const preTotals = new Map<string, number>();
    this.replayCounters(this.plan.slice(0, start), preCounts, preTotals);
    const oldFinalCounts = new Map(this.counts);

    // 4. Walk the new subtree from the state before the old one.
    this.counts = preCounts;
    this.totals = preTotals;
    const oldPlanLen = this.plan.length;
    this.walk(subtree, ancestors, [...path]);
    const added = this.plan.length - oldPlanLen;

    // 5. Splice the new entries over the old range.
    const newEntries = this.plan.slice(oldPlanLen);
    const newPaths = this.paths.slice(oldPlanLen);
    this.plan = [
      ...this.plan.slice(0, start),
      ...newEntries,
      ...this.plan.slice(end, oldPlanLen),
    ];
    this.paths = [
      ...this.paths.slice(0, start),
      ...newPaths,
      ...this.paths.slice(end, oldPlanLen),
    ];

    // 6. Replay the counters over the entries after the subtree:
    //    positions, raw values and hierarchical paths that moved are
    //    recomputed; entries whose data did not move keep theirs.
    const needsRender: boolean[] = new Array(this.plan.length).fill(false);
    for (let i = start; i < start + added; i++) needsRender[i] = true;
    for (let i = start + added; i < this.plan.length; i++) {
      const entry = this.plan[i];
      const parentHier = entry.parentEntry
        ? entry.parentEntry.hierarchical
        : null;
      let position: number | null;
      let rawValue: string | null;
      if (entry.position !== null) {
        position = this.incrementCounterKey(
          this.counterKeyOf(entry.carrierObjectId, entry.labellerName, parentHier),
        );
        rawValue = this.sequenceRaw(entry.labeller, position);
      } else {
        rawValue = entry.rawValue;
        if (rawValue !== null) {
          this.takeExplicitKey(
            this.counterKeyOf(entry.carrierObjectId, entry.labellerName, parentHier),
            rawValue,
          );
        }
        position = null;
      }
      const hierarchical = joinHierarchical(parentHier, rawValue, entry.separator);
      if (
        entry.parentHier !== parentHier ||
        entry.position !== position ||
        entry.rawValue !== rawValue ||
        entry.hierarchical !== hierarchical
      ) {
        needsRender[i] = true;
      }
      entry.parentHier = parentHier;
      entry.position = position;
      entry.rawValue = rawValue;
      entry.hierarchical = hierarchical;
    }

    // 7. Any entry whose counter key's final count changed (the
    //    template conditions select by the final count) renders again
    //    too — the entries before the subtree included.
    for (let i = 0; i < this.plan.length; i++) {
      if (needsRender[i]) continue;
      const entry = this.plan[i];
      const key = this.counterKeyOf(
        entry.carrierObjectId,
        entry.labellerName,
        entry.parentHier,
      );
      if (oldFinalCounts.get(key) !== this.counts.get(key)) {
        needsRender[i] = true;
      }
    }

    // 8. Render the affected entries; an entry whose carrier's label
    //    changed renders again as well (its `%parent` moved).
    const oldGlobals = this.plan.map((entry) => entry.global);
    for (;;) {
      for (let i = 0; i < this.plan.length; i++) {
        if (needsRender[i]) this.renderEntry(i);
      }
      let propagated = false;
      for (let j = 0; j < oldGlobals.length; j++) {
        if (oldGlobals[j] !== this.plan[j].global) {
          oldGlobals[j] = this.plan[j].global;
          for (let i = 0; i < this.plan.length; i++) {
            if (!needsRender[i] && this.plan[i].carrierEntry === this.plan[j]) {
              needsRender[i] = true;
              propagated = true;
            }
          }
        }
      }
      if (!propagated) break;
    }
    // A target reference (`%target…`, kaleidl/kaleidl-rs#103) resolves
    // against the whole label map: a target elsewhere in the tree may
    // have moved in the replay. With any target in the plan, render the
    // whole plan again and rebuild, so every reference is re-resolved;
    // the incremental reuse is skipped.
    if (this.plan.some((entry) => entry.target !== null)) {
      this.renderPlan();
      this.spliceSnapshot(path, subtree);
      return this;
    }
    this.rebuildResult();

    // 9. Splice the subtree into the snapshot for the next relabel.
    this.spliceSnapshot(path, subtree);
    return this;
  }

  /// Splices a replacement subtree into the snapshot after a relabel.
  private spliceSnapshot(path: number[], subtree: Element): void {
    if (path.length === 0) {
      this.snapshot = snapshotOf(subtree);
      return;
    }
    let at = this.snapshot!;
    for (let i = 0; i < path.length - 1; i++) at = at.children[path[i]];
    at.children[path[path.length - 1]] = snapshotOf(subtree);
  }

  /// The plan entry at exactly `path`, or null (binary search over the
  /// document-ordered paths).
  private entryAtPath(path: number[]): Entry | null {
    let lo = 0;
    let hi = this.paths.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (comparePaths(this.paths[mid], path) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo < this.paths.length &&
      comparePaths(this.paths[lo], path) === 0
      ? this.plan[lo]
      : null;
  }

  /// Replays the counter steps of `entries` into `counts` and `totals`
  /// — what the walk did to them — so a relabel rebuilds the state at
  /// any point of the plan.
  private replayCounters(
    entries: Entry[],
    counts: Map<string, number>,
    totals: Map<string, number>,
  ): void {
    for (const entry of entries) {
      const key = this.counterKeyOf(
        entry.carrierObjectId,
        entry.labellerName,
        entry.parentHier,
      );
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (entry.position !== null) {
        totals.set(key, (totals.get(key) ?? 0) + 1);
      } else if (entry.rawValue && /^[0-9]+$/.test(entry.rawValue)) {
        totals.set(key, Number.parseInt(entry.rawValue, 10));
      }
    }
  }

  private walk(element: Element, ancestors: Frame[], path: number[]): void {
    const [labeller, contextName, labelCarrier] =
      this.resolveOwnLabel(element, ancestors);
    const association = this.nearestAssociation(element, ancestors);
    const frame: Frame = { element, declared: element.context, entry: null };
    if (labeller) {
      frame.entry = this.planElement(
        element, labeller, contextName!, labelCarrier, association, ancestors, path,
      );
    }
    ancestors.push(frame);
    (element.children ?? []).forEach((child, index) => {
      path.push(index);
      this.walk(child, ancestors, path);
      path.pop();
    });
    ancestors.pop();
  }

  private resolveOwnLabel(
    element: Element,
    ancestors: Frame[],
  ): [Instance | null, string | null, Frame | null] {
    if (element.context) {
      const labeller =
        this.resolved.labellerForContext(element.context, element.type);
      if (labeller) {
        const carrier: Frame = { element, declared: element.context, entry: null };
        return [labeller, element.context, carrier];
      }
    }
    for (const frame of [...ancestors].reverse()) {
      if (!frame.declared) continue;
      const labeller =
        this.resolved.labellerForContext(frame.declared, element.type);
      if (labeller) return [labeller, frame.declared, frame];
    }
    return [null, null, null];
  }

  private nearestAssociation(
    element: Element,
    ancestors: Frame[],
  ): Frame | null {
    if (element.context) {
      return { element, declared: element.context, entry: null };
    }
    for (const frame of [...ancestors].reverse()) {
      if (frame.declared) return frame;
    }
    return null;
  }

  private planElement(
    element: Element,
    labeller: Instance,
    contextName: string,
    labelCarrier: Frame | null,
    scopeAssociation: Frame | null,
    ancestors: Frame[],
    path: number[],
  ): Entry {
    const parent = this.findParentEntry(labeller, ancestors);
    const parentHier = parent ? parent.hierarchical : null;
    // MN 112 Labeller#hierarchical_separator: the separator written
    // after the parent entry's labeller value in the hierarchical path
    // (default "."). A lettered-part labeller declares " ".
    // This labeller's own `parent_separator` overrides it, so an asset
    // can join "1-1" under a clause whose subclauses stay "1.1".
    const sepValue =
      labeller.properties?.parent_separator ??
      (parent ? parent.labeller.properties?.hierarchical_separator : undefined);
    const hierarchicalSeparator = sepValue == null ? "." : String(sepValue);
    // An element with an explicit number uses it verbatim as the
    // sequence value and takes no sequence position; an all-digit
    // number still moves the counter (Engine#take_explicit).
    let position: number | null;
    let raw: string | null;
    if (element.number != null) {
      this.takeExplicit(labelCarrier!, labeller, parentHier, element.number);
      position = null;
      raw = element.number;
    } else {
      position = this.incrementCounter(labelCarrier!, labeller, parentHier);
      raw = this.sequenceRaw(labeller, position);
    }
    const entry: Entry = {
      element,
      etype: element.type,
      labeller,
      labellerName: this.resolved.instanceNameOf(labeller),
      contextName,
      carrierObjectId: objectId(labelCarrier!.element),
      carrierEntry: scopeAssociation ? scopeAssociation.entry : null,
      target: element.target ?? null,
      position,
      rawValue: raw,
      parentHier,
      parentEntry: parent,
      hierarchical: joinHierarchical(parentHier, raw, hierarchicalSeparator),
      local: null,
      global: null,
      anchor: null,
      separator: hierarchicalSeparator,
    };
    if (scopeAssociation && scopeAssociation.element === element) {
      scopeAssociation.entry = entry;
      entry.carrierEntry = entry;
    }
    this.plan.push(entry);
    this.paths.push(path.slice());
    return entry;
  }

  private findParentEntry(labeller: Instance, ancestors: Frame[]): Entry | null {
    const parentName = ref(labeller, "parent");
    if (!parentName) return null;
    const parentLabeller = this.resolved.profile.instances[parentName];
    if (!parentLabeller) {
      throw new ResolutionError(
        `labeller ${JSON.stringify(this.resolved.instanceNameOf(labeller))} ` +
          `references undefined parent labeller ${JSON.stringify(parentName)}`,
      );
    }
    const chain = this.resolved.ancestorChain(
      this.resolved.instanceNameOf(labeller),
    );
    for (const frame of [...ancestors].reverse()) {
      const entry = frame.entry;
      if (entry && chain.includes(entry.labellerName)) return entry;
    }
    const parentType = parentLabeller.properties?.type;
    for (const frame of [...ancestors].reverse()) {
      const entry = frame.entry;
      if (entry && entry.etype === parentType) return entry;
    }
    return null;
  }

  private counterKey(
    carrier: Frame,
    labeller: Instance,
    parentHier: string | null,
  ): string {
    return this.counterKeyOf(
      objectId(carrier.element),
      this.resolved.instanceNameOf(labeller),
      parentHier,
    );
  }

  /// The counter key of a carrier, labeller and hierarchical scope —
  /// the same key for a frame and for a plan entry's recorded values.
  private counterKeyOf(
    carrierObjectId: number,
    labellerName: string,
    parentHier: string | null,
  ): string {
    return `${carrierObjectId}\u0000${labellerName}\u0000${parentHier ?? ""}`;
  }

  private incrementCounter(
    carrier: Frame,
    labeller: Instance,
    parentHier: string | null,
  ): number {
    return this.incrementCounterKey(this.counterKey(carrier, labeller, parentHier));
  }

  /// Takes the next position of `key`: one more element labeled, one
  /// more position taken.
  private incrementCounterKey(key: string): number {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const n = (this.totals.get(key) ?? 0) + 1;
    this.totals.set(key, n);
    return n;
  }

  // An element with an explicit number takes no sequence position. An
  // all-digit number ("0", "5") becomes the counter's position, so
  // the next sibling follows on from it, as an author numbering by
  // hand expects; any other number ("3bis", "A.1") leaves the
  // counter where it was.
  private takeExplicit(
    carrier: Frame,
    labeller: Instance,
    parentHier: string | null,
    number: string,
  ): void {
    this.takeExplicitKey(this.counterKey(carrier, labeller, parentHier), number);
  }

  private takeExplicitKey(key: string, number: string): void {
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    if (/^[0-9]+$/.test(number)) {
      this.totals.set(key, Number.parseInt(number, 10));
    }
  }

  private sequenceRaw(labeller: Instance, position: number): string | null {
    const name = ref(labeller, "sequence");
    if (!name) return null;
    const sequence = this.profileSequence(name);
    if (!sequence) {
      throw new ResolutionError(
        `undefined sequence: ${JSON.stringify(name)}`,
      );
    }
    return valueFor(sequence, position, (refName) =>
      this.profileSequence(refName),
    );
  }

  // Resolver#lookup_sequence: the profile-declared sequence instance
  // for the given reference name, else the default registry.
  private profileSequence(name: string): Instance | null {
    return this.resolved.profile.sequence(name) ?? lookupSequence(name);
  }

  /// Renders one plan entry: selects its templates by the final count
  /// of its counter key and fills `local` / `global`.
  private renderEntry(i: number): void {
    const entry = this.plan[i];
    const labeller = entry.labeller;
    // The template conditions count the elements labeled per
    // counter key, explicit numbers included.
    const total =
      this.counts.get(
        this.counterKeyOf(entry.carrierObjectId, entry.labellerName, entry.parentHier),
      ) ?? 1;
    const localTemplate = selectTemplate(
      this.templates(labeller, "template"), total,
    );
    if (!localTemplate) {
      throw new ResolutionError(
        `labeller ${JSON.stringify(entry.labellerName)} has no label template`,
      );
    }
    const bindings: Record<string, any> = {
      n: entry.rawValue,
      pn: entry.parentHier,
      h: entry.hierarchical,
      parent: entry.carrierEntry ? entry.carrierEntry.global : null,
      target: entry.target,
      labels: this.labelsInput,
      pattern: localTemplate.properties?.pattern,
    };
    entry.local = render(localTemplate.properties.pattern, bindings);
    const globals = this.templates(labeller, "global_template");
    if (!globals.length) {
      entry.global = entry.local;
    } else {
      const globalTemplate = selectTemplate(globals, total)!;
      bindings.pattern = globalTemplate.properties?.pattern;
      bindings.self = entry.local;
      entry.global = render(globalTemplate.properties.pattern, bindings);
    }
    // The anchor (kaleidl/kaleidl-rs#136): rendered after the local
    // label, with the same bindings plus `self` = the element's local
    // label; an empty rendering assigns no anchor (not an error).
    const anchor = anchorPattern(labeller);
    if (anchor !== null) {
      bindings.pattern = anchor;
      bindings.self = entry.local;
      const rendered = render(anchor, bindings);
      entry.anchor = rendered === "" ? null : rendered;
    } else {
      entry.anchor = null;
    }
  }

  /// Substitutes the `%target…` markers (kaleidl/kaleidl-rs#103) from
  /// the completed label map: an id lookup over the labeled elements
  /// (the same map `labelsByElementId` exposes), so a forward
  /// reference — the target labeled later in the walk — and a
  /// reference across a collection's parts resolve the same way. A
  /// target whose own label carries a marker resolves recursively; a
  /// cycle is an error.
  private resolveTargets(): void {
    const hasMarkers = this.plan.some(
      (entry) =>
        (entry.local !== null && hasTargetMarker(entry.local)) ||
        (entry.global !== null && hasTargetMarker(entry.global)) ||
        (entry.anchor !== null && hasTargetMarker(entry.anchor)),
    );
    if (!hasMarkers) return;
    const byId = new Map<string, number>();
    this.plan.forEach((entry, index) => {
      if (entry.element.id) byId.set(entry.element.id, index);
    });
    const indexOf = new Map<Entry, number>();
    this.plan.forEach((entry, index) => indexOf.set(entry, index));
    const local = this.plan.map((entry) => entry.local);
    const global = this.plan.map((entry) => entry.global);
    const hierarchical = this.plan.map((entry) => entry.hierarchical);
    const carrier = this.plan.map((entry) =>
      entry.carrierEntry ? indexOf.get(entry.carrierEntry) ?? null : null,
    );
    const resolver = new TargetResolver(byId, local, global, hierarchical, carrier);
    const resolved: [string | null, string | null, string | null][] = [];
    for (let index = 0; index < this.plan.length; index++) {
      const entryLocal = local[index];
      const entryGlobal = global[index];
      const entryAnchor = this.plan[index].anchor;
      const localText =
        entryLocal !== null && hasTargetMarker(entryLocal)
          ? resolver.expand(entryLocal)
          : entryLocal;
      const globalText =
        entryGlobal !== null && hasTargetMarker(entryGlobal)
          ? resolver.expand(entryGlobal)
          : entryGlobal;
      const anchorText =
        entryAnchor !== null && hasTargetMarker(entryAnchor)
          ? resolver.expand(entryAnchor)
          : entryAnchor;
      resolved.push([localText, globalText, anchorText]);
    }
    for (let index = 0; index < this.plan.length; index++) {
      this.plan[index].local = resolved[index][0];
      this.plan[index].global = resolved[index][1];
      this.plan[index].anchor = resolved[index][2];
    }
  }

  /// Rebuilds the run's outputs — the document-order result and the
  /// id-keyed map — from the rendered plan entries. Entries in `skip`
  /// (the elements that failed rendering in a label report) are left
  /// out.
  private rebuildResult(skip?: Set<number>): void {
    this._result = new Result();
    this.labels = new Map();
    const assigned = new Set<string>();
    this.plan.forEach((entry, index) => {
      if (skip?.has(index)) return;
      if (entry.local === null || entry.global === null) return;
      // The full Label surface (Engine#build_label): the rendered
      // forms plus the values the walk captured — the hierarchical
      // path, the sequence value, the context position and the
      // labeller's model id.
      const label: Label = {
        value: entry.local,
        reference: entry.global,
        hierarchical: entry.hierarchical,
        sequenceValue: entry.rawValue,
        // An explicit-numbered element takes no sequence position.
        position: entry.position ?? undefined,
        labellerId: ref(entry.labeller, "id") || null,
        contentElement: entry.element.id || null,
        anchor: uniqueAnchor(entry.anchor, assigned),
      };
      this._result.add(label, entry.element);
      if (entry.element.id) {
        this.labels.set(entry.element.id, label);
      }
    });
  }

  private templates(labeller: Instance, key: string): Instance[] {
    return refs(labeller, key)
      .map((n) => this.resolved.profile.instances[n])
      .filter((t): t is Instance => t != null);
  }
}

export { profileToLml, writeInstance } from "./lml-writer.js";
export { lint, lintDocument, type Finding, type DocumentFinding } from "./lint.js";
export { WasmCore, WasmSession, type WasmPkg, type WasmSessionPkg } from "./wasm-core.js";

// ---------------------------------------------------------------------------
// Precono diagnostics and channels (kaleidl/kaleidl-ts#102)
//
// Precono (precono.org) is the shared diagnostics-and-channels data
// model: a failure is a `Diagnostic` value carrying a stable `KALEIDL_*`
// code declared by the `kaleidl` profile fragment, and telemetry is
// emitted on the declared channels to a handler the host installs. The
// default `NullHandler` discards every event — the library prints nothing.
//
// Precono 0.1.2 (schema 0.3.0, kaleidl/kaleidl-ts#107): every diagnostic
// and event carries a `classification` (messages carrying the profile
// path are `internal`, everything else `public`), lint diagnostics whose
// finding has a machine-applicable remedy carry a `Fix` (an
// `unreachable_instance` is deleted through an abstract `Location`
// symbol), and the profile declares the channel and extension
// classifications. The SARIF projection over the SDK's `toSarif` lives
// in `sarif.ts` (`kaleidl/sarif`): `precono` is ESM-only, so this pure
// entry imports it for types only.
// ---------------------------------------------------------------------------

/** The `source` value of the kaleidl diagnostics and channels. */
export const PRECONO_SOURCE = "kaleidl";

/** The Precono schema version the profile fragment and messages target —
 * mirrors `precono.SCHEMA_VERSION` (precono 0.1.2); the tests hold the
 * two equal. Kept a local constant so the pure entry imports `precono`
 * for types only (the entry stays platform-free, and the CJS build does
 * not require an ESM-only package). */
export const PRECONO_SCHEMA_VERSION = "0.3.0";

/** The Precono log levels, least severe first — mirrors `precono.LEVELS`. */
export const PRECONO_LEVELS: readonly Level[] = [
  "trace",
  "debug",
  "info",
  "warn",
  "error",
  "fatal",
];

/** The declared channel profile-loading telemetry is emitted on. */
export const PRECONO_PROFILE_CHANNEL = "kaleidl.profile";

export interface PreconoCodeEntry {
  source: string;
  default_severity: "error" | "warning" | "info" | "hint";
  summary: string;
  doc_url?: string;
}

export interface PreconoExtensionEntry {
  type: string;
  description?: string;
  applies_to?: string[];
  classification?: Classification;
}

export interface PreconoChannelEntry {
  name: string;
  level: Level;
  source: string;
  description?: string;
  classification?: Classification;
}

export interface PreconoProfileFragment {
  profile: string;
  profile_version: string;
  schema_version: string;
  source: string;
  description: string;
  code_prefixes: string[];
  codes: Record<string, PreconoCodeEntry>;
  extensions: Record<string, PreconoExtensionEntry>;
  channels: PreconoChannelEntry[];
}

function preconoCode(summary: string, defaultSeverity: "error" | "warning"): PreconoCodeEntry {
  return {
    source: PRECONO_SOURCE,
    default_severity: defaultSeverity,
    summary,
    doc_url: "https://www.precono.org/docs/",
  };
}

/** The classification ranks, least restrictive first — the order of
 * `precono.CLASSIFICATIONS` (mirrored locally, like [PRECONO_LEVELS], so
 * the pure entry imports `precono` for types only). */
const CLASSIFICATION_RANK: Record<Classification, number> = {
  public: 0,
  internal: 1,
  private: 2,
  secret: 3,
};

/** The most restrictive classification the profile declares for any of
 * `keys` — the extension attributes a message carries (only keys the
 * profile declares as extensions carry a label) — floored at `fallback`.
 * A message carrying the profile path is therefore at least `internal`,
 * everything else keeps the floor (usually `public`). */
function classificationWith(keys: Iterable<string>, fallback: Classification): Classification {
  let result = fallback;
  for (const key of keys) {
    const label = PRECONO_PROFILE.extensions[key]?.classification;
    if (label !== undefined && CLASSIFICATION_RANK[label] > CLASSIFICATION_RANK[result]) {
      result = label;
    }
  }
  return result;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

/**
 * The `kaleidl` Precono profile fragment: source `kaleidl`, the
 * `KALEIDL_*` diagnostic codes the port raises and its lint findings map
 * to, the `kaleidl.*` extension attributes with their data
 * classifications, and the declared `kaleidl.profile` channel. Validated
 * by `precono.validateProfile`; a host aggregates it into a
 * `precono.Registry` ([preconoProfile] returns a copy the host cannot
 * corrupt).
 */
export const PRECONO_PROFILE: PreconoProfileFragment = deepFreeze({
  profile: PRECONO_SOURCE,
  profile_version: "0.1.0",
  schema_version: PRECONO_SCHEMA_VERSION,
  source: PRECONO_SOURCE,
  description:
    "Kaleidl — the MN 112 (LADL) labeling engine: LADL profile loading, " +
    "linting and labeling of content trees.",
  code_prefixes: ["KALEIDL_"],
  codes: {
    KALEIDL_ERROR: preconoCode(
      "A Kaleidl failure that is not otherwise classified.",
      "error",
    ),
    KALEIDL_PARSE_ERROR: preconoCode("A profile document could not be parsed.", "error"),
    KALEIDL_RESOLUTION_ERROR: preconoCode(
      "A profile references an instance that is not declared.",
      "error",
    ),
    KALEIDL_SEQUENCE_EXHAUSTED: preconoCode(
      "A sequence cannot produce the requested position.",
      "error",
    ),
    KALEIDL_UNREACHABLE_INSTANCE: preconoCode(
      "A profile instance is not reachable from the label style.",
      "warning",
    ),
    KALEIDL_CONTEXT_WITHOUT_LABELLER: preconoCode(
      "A label context has no labeller.",
      "warning",
    ),
    KALEIDL_LABELLER_WITHOUT_TEMPLATE: preconoCode(
      "A labeller has no label template.",
      "warning",
    ),
    KALEIDL_DUPLICATE_LABELLER_ID: preconoCode(
      "More than one labeller shares the same model id.",
      "warning",
    ),
    KALEIDL_SEQUENCE_SHADOWS_BUILTIN: preconoCode(
      "A profile sequence shadows a built-in MN 112 sequence.",
      "warning",
    ),
    KALEIDL_MISSING_ELEMENT_ID: preconoCode(
      "A content element has no id.",
      "warning",
    ),
    KALEIDL_DUPLICATE_ELEMENT_ID: preconoCode(
      "More than one content element shares the same id.",
      "error",
    ),
    KALEIDL_SELF_TARGET: preconoCode(
      "A content element targets itself.",
      "error",
    ),
    KALEIDL_DANGLING_TARGET: preconoCode(
      "A content element targets an unknown element id.",
      "error",
    ),
  },
  extensions: {
    "kaleidl.element": {
      type: "string",
      description:
        "Content element id involved in the diagnostic, e.g. a document " +
        "lint finding's element.",
      applies_to: ["Diagnostic"],
      classification: "public",
    },
    "kaleidl.instance": {
      type: "string",
      description:
        "Profile instance name involved in the diagnostic, e.g. a lint " +
        "finding's instance.",
      applies_to: ["Diagnostic"],
      classification: "public",
    },
    "kaleidl.path": {
      type: "string",
      description: "Profile file path involved in the diagnostic or event.",
      applies_to: ["Diagnostic", "LogEvent"],
      classification: "internal",
    },
  },
  channels: [
    {
      name: PRECONO_PROFILE_CHANNEL,
      level: "info",
      source: PRECONO_SOURCE,
      description: "Profile loading and linting telemetry.",
      classification: "internal",
    },
  ],
});

/** The channels the profile declares. */
export const PRECONO_CHANNELS: readonly PreconoChannelEntry[] = PRECONO_PROFILE.channels;

/** The `kaleidl` profile fragment as a copy — the declarations belong to
 * the library, not the host. */
export function preconoProfile(): PreconoProfileFragment {
  return JSON.parse(JSON.stringify(PRECONO_PROFILE));
}

/** The channels the `kaleidl` profile declares, as a copy. */
export function preconoChannels(): PreconoChannelEntry[] {
  return JSON.parse(JSON.stringify(PRECONO_PROFILE.channels));
}

/** The profile lint check code to the `KALEIDL_*` profile code. */
const LINT_CODES: Record<string, string> = {
  unreachable_instance: "KALEIDL_UNREACHABLE_INSTANCE",
  context_without_labeller: "KALEIDL_CONTEXT_WITHOUT_LABELLER",
  labeller_without_template: "KALEIDL_LABELLER_WITHOUT_TEMPLATE",
  duplicate_labeller_id: "KALEIDL_DUPLICATE_LABELLER_ID",
  sequence_shadows_builtin: "KALEIDL_SEQUENCE_SHADOWS_BUILTIN",
};

function makeDiagnostic(
  code: string,
  severity: "error" | "warning" | "info" | "hint",
  message: string,
  metadata?: Record<string, unknown>,
  fix?: Fix,
): Diagnostic {
  const diagnostic: Diagnostic = {
    schema_version: PRECONO_SCHEMA_VERSION,
    code,
    severity,
    message,
    source: PRECONO_SOURCE,
    classification: classificationWith(
      metadata === undefined ? [] : Object.keys(metadata),
      "public",
    ),
    unmapped: {},
  };
  if (metadata !== undefined) diagnostic.metadata = metadata;
  if (fix !== undefined) diagnostic.fix = fix;
  return diagnostic;
}

/**
 * The Precono `Diagnostic` for a failure: the code by error kind —
 * `KALEIDL_PARSE_ERROR` for `ParseError`, `KALEIDL_RESOLUTION_ERROR` for
 * `ResolutionError`, `KALEIDL_SEQUENCE_EXHAUSTED` for
 * `SequenceExhaustedError`, `KALEIDL_ERROR` otherwise (including a plain
 * `KaleidlError` or a non-Kaleidl error) — severity `error`, source
 * `kaleidl`, and the error's message.
 */
export function diagnosticFor(error: unknown): Diagnostic {
  return makeDiagnostic(errorCode(error), "error", errorMessage(error));
}

/** The `KALEIDL_*` code an error maps to (the [diagnosticFor] mapping,
 * also carried by a label report's `LabelError`). */
function errorCode(error: unknown): string {
  if (error instanceof ParseError) return "KALEIDL_PARSE_ERROR";
  if (error instanceof ResolutionError) return "KALEIDL_RESOLUTION_ERROR";
  if (error instanceof SequenceExhaustedError) return "KALEIDL_SEQUENCE_EXHAUSTED";
  return "KALEIDL_ERROR";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The machine-applicable fix for a lint finding, when one exists.
 *
 * An `unreachable_instance` finding deletes the instance: the edit is
 * anchored on an abstract `Location` carrying the instance name as its
 * `symbol`, and carries no replacement (deletion). Nothing in the style
 * reaches the instance, so deleting it changes no label. The other lint
 * findings have no single deterministic edit — a missing template, an
 * ambiguous labeller id or a shadowed sequence needs a human choice —
 * and carry no fix.
 */
function findingFix(finding: Finding): Fix | undefined {
  if (finding.code !== "unreachable_instance" || finding.instance == null) return undefined;
  const instance = JSON.stringify(finding.instance);
  return {
    applicability: "safe",
    confidence: 0.9,
    rationale:
      `Instance ${instance} is not reachable from the label style — no context, ` +
      "labeller or template references it — so deleting it changes no label.",
    edits: [
      {
        location: { symbol: finding.instance, unmapped: {} },
        unmapped: {},
      },
    ],
    links: ["https://www.precono.org/docs/"],
    unmapped: {},
  };
}

/** The Precono `Diagnostic` for a lint finding: its check code mapped to
 * the `KALEIDL_*` profile code, the finding's severity and message, its
 * instance carried as the `kaleidl.instance` metadata extension, and a
 * `Fix` where a machine-applicable remediation exists. */
export function diagnosticForFinding(finding: Finding): Diagnostic {
  const code = LINT_CODES[finding.code] ?? "KALEIDL_ERROR";
  const metadata =
    finding.instance == null ? undefined : { "kaleidl.instance": finding.instance };
  return makeDiagnostic(
    code,
    finding.severity === "error" ? "error" : "warning",
    finding.message,
    metadata,
    findingFix(finding),
  );
}

/** The Precono `Diagnostic` for every finding of a `lint` run. */
export function lintDiagnostics(findings: Finding[]): Diagnostic[] {
  return findings.map(diagnosticForFinding);
}

/** The document lint check code to the `KALEIDL_*` profile code. */
const DOCUMENT_LINT_CODES: Record<string, string> = {
  missing_element_id: "KALEIDL_MISSING_ELEMENT_ID",
  duplicate_element_id: "KALEIDL_DUPLICATE_ELEMENT_ID",
  self_target: "KALEIDL_SELF_TARGET",
  dangling_target: "KALEIDL_DANGLING_TARGET",
};

/** The Precono `Diagnostic` for a document lint finding
 * (kaleidl/kaleidl-rs#136): its check code mapped to the `KALEIDL_*`
 * profile code, the finding's severity and message, and its element
 * id carried as the `kaleidl.element` metadata extension. */
export function diagnosticForDocumentFinding(finding: DocumentFinding): Diagnostic {
  const code = DOCUMENT_LINT_CODES[finding.code] ?? "KALEIDL_ERROR";
  const metadata =
    finding.element == null ? undefined : { "kaleidl.element": finding.element };
  return makeDiagnostic(
    code,
    finding.severity === "error" ? "error" : "warning",
    finding.message,
    metadata,
  );
}

/** The Precono `Diagnostic` for every finding of a `lintDocument` run. */
export function documentLintDiagnostics(findings: DocumentFinding[]): Diagnostic[] {
  return findings.map(diagnosticForDocumentFinding);
}

/** The Precono `Diagnostic` for one [LabelError] of a label report
 * (kaleidl/kaleidl-rs#136): its code, severity `error`, message, and the
 * element id as the `kaleidl.element` metadata extension when present. */
export function labelErrorDiagnostic(error: LabelError): Diagnostic {
  const metadata =
    error.element == null ? undefined : { "kaleidl.element": error.element };
  return makeDiagnostic(error.code, "error", error.message, metadata);
}

/** The Precono `Diagnostic` for every error of a label report. */
export function labelErrorDiagnostics(errors: LabelError[]): Diagnostic[] {
  return errors.map(labelErrorDiagnostic);
}

/** The host-installed sink for channel telemetry. */
export interface ChannelHandler {
  handle(event: LogEvent): void;
}

/** The default channel handler: drops every event. The library prints
 * nothing unless a host installs a handler ([setChannelHandler]). */
export class NullHandler implements ChannelHandler {
  handle(_event: LogEvent): void {}
}

const NULL_HANDLER = Object.freeze(new NullHandler());
let installedChannelHandler: ChannelHandler | null = null;

/** The installed channel handler; the default `NullHandler` while a host
 * has not installed one. */
export function channelHandler(): ChannelHandler {
  return installedChannelHandler ?? NULL_HANDLER;
}

/** Installs the host's channel handler (profile loading and [log]
 * deliver events to it); `null` restores the default `NullHandler`.
 * Returns the installed handler. */
export function setChannelHandler(handler: ChannelHandler | null): ChannelHandler {
  installedChannelHandler = handler;
  return channelHandler();
}

/** Runs `fn` with `handler` installed, restoring the previous handler. */
export function withChannelHandler<T>(handler: ChannelHandler | null, fn: () => T): T {
  const previous = installedChannelHandler;
  installedChannelHandler = handler;
  try {
    return fn();
  } finally {
    installedChannelHandler = previous;
  }
}

/**
 * The declared-channel logger: accepts only channels the profile
 * declares, drops events below the channel's declared minimum level, and
 * hands `LogEvent` values to the handler. With the default `NullHandler`
 * no event is constructed.
 */
export class ChannelLogger {
  private readonly channels: Map<
    string,
    { minimum: number; classification: Classification }
  >;
  readonly handler: ChannelHandler;

  constructor(
    channels: readonly PreconoChannelEntry[] = PRECONO_CHANNELS,
    handler: ChannelHandler = channelHandler(),
  ) {
    this.channels = new Map(
      channels.map((channel) => [
        channel.name,
        {
          minimum: PRECONO_LEVELS.indexOf(channel.level),
          classification: channel.classification ?? "public",
        },
      ]),
    );
    this.handler = handler;
  }

  /** The declared channel names. */
  channelNames(): string[] {
    return [...this.channels.keys()];
  }

  /** Whether `name` is a declared channel. */
  declared(name: string): boolean {
    return this.channels.has(name);
  }

  /** Emits `level` on a declared `channel`; returns the `LogEvent`, or
   * null when the channel is not declared, the level is below the
   * channel's declared minimum (or not a Precono level), or the handler
   * is the null handler. The event's `classification` is the most
   * restrictive label the profile declares for the channel and the
   * extension attributes it carries (the profile-load event, carrying
   * the path, is `internal`). */
  log(
    channel: string,
    level: Level,
    message?: string,
    attributes?: Record<string, unknown>,
  ): LogEvent | null {
    const declared = this.channels.get(channel);
    if (declared === undefined) return null;
    const rank = PRECONO_LEVELS.indexOf(level);
    if (rank < 0 || rank < declared.minimum) return null;
    if (this.handler instanceof NullHandler) return null;
    const event: LogEvent = {
      schema_version: PRECONO_SCHEMA_VERSION,
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      channel,
      level,
      classification: classificationWith(
        attributes === undefined ? [] : Object.keys(attributes),
        declared.classification,
      ),
      unmapped: {},
    };
    if (message !== undefined) event.message = message;
    if (attributes !== undefined) event.attributes = { ...attributes };
    this.handler.handle(event);
    return event;
  }
}

/** The channel logger over the profile's declared channels and the
 * installed channel handler. */
export function channelLogger(): ChannelLogger {
  return new ChannelLogger(PRECONO_CHANNELS, channelHandler());
}

/** Emits a telemetry event on a declared channel to the installed
 * channel handler. Returns the `LogEvent`, or null when the event is
 * dropped (undeclared channel, level below the channel's declared
 * minimum, or the null handler). */
export function log(
  channel: string,
  level: Level = "info",
  message?: string,
  attributes?: Record<string, unknown>,
): LogEvent | null {
  return channelLogger().log(channel, level, message, attributes);
}

/** Emits the profile-load telemetry event on the declared
 * `kaleidl.profile` channel. */
export function logProfileLoaded(path: string, instances: number): LogEvent | null {
  return log(PRECONO_PROFILE_CHANNEL, "info", "Loaded profile", { path, instances });
}
