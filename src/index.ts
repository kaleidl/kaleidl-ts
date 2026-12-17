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
 * labelFor/localFor/globalFor), Profile's named instance tables
 * (labeller/labellerById/context/template/sequence and the four name
 * listings), the public sequence evaluator Sequences.value_for with
 * the default registry (valueFor/lookupSequence/DEFAULT_SEQUENCES),
 * and the ContentElement builder (definition, addChild, depth-first
 * iteration).
 */
import * as yaml from "js-yaml";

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

  constructor(init?: Partial<Element> & { labelContext?: string | null }) {
    this.type = init?.type ?? "";
    this.id = init?.id ?? "";
    this.context = init?.context ?? init?.labelContext ?? null;
    this.children = init?.children ?? [];
    this.definition = init?.definition ?? null;
    this.number = init?.number ?? null;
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
}

// Error taxonomy mirroring Kaleidl::Error and its subclasses
// (lib/kaleidl/errors.rb): every LADL failure derives from the common
// base, so callers can catch the family or discriminate the kind.
export class KaleidlError extends Error {}
export class ParseError extends KaleidlError {}
export class ResolutionError extends KaleidlError {}

export const LABEL_VOCABULARY: Record<string, string> = {
  clause: "Clause",
  subclause: "Clause",
  annex: "Annex",
  appendix: "Appendix",
  section: "Section",
  figure: "Figure",
  table: "Table",
  formula: "Formula",
  inequality: "Inequality",
  note: "NOTE",
  note_xref: "NOTE",
  note_to_entry: "Note { $n } to entry",
  note_to_entry_xref: "{ $parent }, Note { $n } to entry",
  example: "EXAMPLE",
  example_xref: "EXAMPLE",
  termexample: "EXAMPLE",
  list: "List",
  introduction: "Introduction",
  norm_annex: "normative",
  inform_annex: "informative",
};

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

const PLACEHOLDER = /%pn|%parent|%self|%h|%n|\{([A-Za-z][A-Za-z0-9_]*)\}/g;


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
export function resolveMessage(value: string, bindings: Record<string, any>): string {
  const labels: Record<string, string> = {};
  for (const [key, val] of Object.entries(bindings?.labels ?? {})) {
    labels[key] = String(val);
  }
  const locale = labels._locale ?? "en";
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
  const rendered = bundle.format("kaleidl_entry", {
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

const PROFILE_SCHEMA = "mn112/1";
const PROFILE_INSTANCE_TYPES = new Set([
  "LabelStyle",
  "LabelContext",
  "Labeller",
  "LabelTemplate",
  "NumericSequence",
  "CharacterSequence",
  "ContentElement",
  "Label",
]);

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
    if (!PROFILE_INSTANCE_TYPES.has(entry.type)) {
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
  if (data.schema !== PROFILE_SCHEMA) {
    throw new ParseError(
      `unsupported schema ${JSON.stringify(data.schema)}; expected ${JSON.stringify(PROFILE_SCHEMA)}`,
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

const CYRILLIC_UPPER = [
  "А", "Б", "В", "Г", "Д", "Е", "Ж", "З", "И", "Й", "К", "Л", "М", "Н",
  "О", "П", "Р", "С", "Т", "У", "Ф", "Х", "Ц", "Ч", "Ш", "Щ", "Ъ", "Ы",
  "Ь", "Э", "Ю", "Я",
];
const CYRILLIC_LOWER = CYRILLIC_UPPER.map((c) => c.toLowerCase());
const GREEK_UPPER = [
  "Α", "Β", "Γ", "Δ", "Ε", "Ζ", "Η", "Θ", "Ι", "Κ", "Λ", "Μ", "Ν", "Ξ",
  "Ο", "Π", "Ρ", "Σ", "Τ", "Υ", "Φ", "Χ", "Ψ", "Ω",
];
const GREEK_LOWER = GREEK_UPPER.map((c) => c.toLowerCase());
const HEBREW = [
  "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י", "כ", "ל", "מ", "נ",
  "ס", "ע", "פ", "צ", "ק", "ר", "ש", "ת",
];
const KATAKANA_IROHA = [
  "イ", "ロ", "ハ", "ニ", "ホ", "ヘ", "ト", "チ", "リ", "ヌ", "ル", "ヲ",
  "ワ", "カ", "ヨ", "タ", "レ", "ソ", "ツ", "ネ", "ナ", "ラ", "ム", "ウ",
  "ヰ", "ノ", "オ", "ク", "ヤ", "マ", "ケ", "フ", "コ", "エ", "テ", "ア",
  "サ", "キ", "ユ", "メ", "ミ", "シ", "ヱ", "ヒ", "モ", "セ", "ス",
];
const KATAKANA = [
  "ア", "イ", "ウ", "エ", "オ", "カ", "キ", "ク", "ケ", "コ", "サ", "シ",
  "ス", "セ", "ソ", "タ", "チ", "ツ", "テ", "ト", "ナ", "ニ", "ヌ", "ネ",
  "ノ", "ハ", "ヒ", "フ", "ヘ", "ホ", "マ", "ミ", "ム", "メ", "モ", "ヤ",
  "ユ", "ヨ", "ラ", "リ", "ル", "レ", "ロ", "ワ", "ヲ", "ン",
];
const HANGUL = [
  "가", "나", "다", "라", "마", "바", "사", "아", "자", "차", "카", "타",
  "파", "하",
];
const ARABIC_ABJAD = [
  "أ", "ب", "ج", "د", "ه", "و", "ز", "ح", "ط", "ي", "ك", "ل", "م", "ن",
  "س", "ع", "ف", "ص", "ق", "ر", "ش", "ت", "ث", "خ", "ذ", "ض", "ظ", "غ",
];
const ROMAN: [number, string][] = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"],
  [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"],
  [5, "V"], [4, "IV"], [1, "I"],
];

// The Armenian letter-numeral tradition (MN 112 "Letter-numeral
// traditions"), descending: units Ա–Թ (1–9, U+0531–U+0539), decades
// Ժ–Ղ (10–90, U+053A–U+0542), hundreds Ճ–Ջ (100–900, U+0543–U+054B) and
// thousands Ռ onwards (1000–9000, U+054C–U+0554). Additive with no
// subtractive forms — ԺԱ = 11 — as in CLDR's `%armenian-upper` rules.
const ARMENIAN: [number, string][] = [
  [9000, "Ք"], [8000, "Փ"], [7000, "Ւ"], [6000, "Ց"], [5000, "Ր"],
  [4000, "Տ"], [3000, "Վ"], [2000, "Ս"], [1000, "Ռ"],
  [900, "Ջ"], [800, "Պ"], [700, "Չ"], [600, "Ո"], [500, "Շ"],
  [400, "Ն"], [300, "Յ"], [200, "Մ"], [100, "Ճ"],
  [90, "Ղ"], [80, "Ձ"], [70, "Հ"], [60, "Կ"], [50, "Ծ"],
  [40, "Խ"], [30, "Լ"], [20, "Ի"], [10, "Ժ"],
  [9, "Թ"], [8, "Ը"], [7, "Է"], [6, "Զ"], [5, "Ե"],
  [4, "Դ"], [3, "Գ"], [2, "Բ"], [1, "Ա"],
];

// The Georgian letter-numeral tradition, descending. Unlike Armenian the
// numeral alphabet is not the modern letter order — it runs through the
// archaic letters ჱ (8), ჲ (60), ჴ (7000) and ჵ (10000) — so the values
// are spelled out one by one (CLDR's `%georgian` rules; the Mkhedruli
// letters carry no numeric property in the UCD).
const GEORGIAN: [number, string][] = [
  [10000, "ჵ"], [9000, "ჰ"], [8000, "ჯ"], [7000, "ჴ"], [6000, "ხ"],
  [5000, "ჭ"], [4000, "წ"], [3000, "ძ"], [2000, "ც"], [1000, "ჩ"],
  [900, "შ"], [800, "ყ"], [700, "ღ"], [600, "ქ"], [500, "ფ"],
  [400, "უ"], [300, "ტ"], [200, "ს"], [100, "რ"],
  [90, "ჟ"], [80, "პ"], [70, "ო"], [60, "ჲ"], [50, "ნ"],
  [40, "მ"], [30, "ლ"], [20, "კ"], [10, "ი"],
  [9, "თ"], [8, "ჱ"], [7, "ზ"], [6, "ვ"], [5, "ე"],
  [4, "დ"], [3, "გ"], [2, "ბ"], [1, "ა"],
];

// One East-Asian compound-numeral grammar: the digit table and the three
// magnitude markers. The Chinese, Japanese and Korean systems and the
// amendment's Chinese ledger variant all compound identically — they
// differ only in this table.
interface CjkGrammar {
  units: string[];
  ten: string;
  hundred: string;
  thousand: string;
  groups: [string, string];
  mandatoryUnitOnTens: boolean;
  zeroOnEmptyPosition: boolean;
}

const LEDGER_UNITS = ["零", "壹", "贰", "叁", "肆", "伍", "陆", "柒", "捌", "玖"];

const CJK: Record<string, CjkGrammar> = {
  chinese: {
    units: ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
    ten: "十",
    hundred: "百",
    thousand: "千",
    groups: ["万", "亿"],
    mandatoryUnitOnTens: false,
    zeroOnEmptyPosition: false,
  },
  japanese: {
    units: ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
    ten: "十",
    hundred: "百",
    thousand: "千",
    groups: ["万", "億"],
    mandatoryUnitOnTens: false,
    zeroOnEmptyPosition: false,
  },
  korean: {
    units: ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"],
    ten: "십",
    hundred: "백",
    thousand: "천",
    groups: ["만", "억"],
    mandatoryUnitOnTens: false,
    zeroOnEmptyPosition: false,
  },
  chinese_ledger: {
    units: LEDGER_UNITS,
    ten: "拾",
    hundred: "佰",
    thousand: "仟",
    groups: ["万", "亿"],
    mandatoryUnitOnTens: false,
    zeroOnEmptyPosition: false,
  },
  chinese_ledger_financial: {
    units: LEDGER_UNITS,
    ten: "拾",
    hundred: "佰",
    thousand: "仟",
    groups: ["万", "亿"],
    mandatoryUnitOnTens: true,
    zeroOnEmptyPosition: true,
  },
};

function numericSpec(fmt: string) {
  return { type: "NumericSequence", properties: { initial_value: 1, increment: 1, format: fmt } };
}

// The default sequences required of a LADL-compliant runtime (MN 112
// "NumericSequence").
export const BUILTIN_SEQUENCE_SPECS: Record<
  string, { type: string; properties: Record<string, any> }
> = {
  DecimalNumericSequence: numericSpec("decimal"),
  ArabicNumericSequence: numericSpec("arabic_indic"),
  ArabicIndicNumericSequence: {
    type: "NumericSequence",
    properties: { initial_value: 1, increment: 1, format: "arabic_indic", char_direction: "rtl" },
  },
  RomanUpperNumericSequence: numericSpec("roman_upper"),
  RomanLowerNumericSequence: numericSpec("roman_lower"),
  AlphaUpperNumericSequence: numericSpec("alpha_upper"),
  AlphaLowerNumericSequence: numericSpec("alpha_lower"),
  ChineseNumericSequence: numericSpec("chinese"),
  JapaneseNumericSequence: numericSpec("japanese"),
  KoreanNumericSequence: numericSpec("korean"),
  // MN 112 "Enclosed sequences".
  CircledNumericSequence: numericSpec("circled"),
  ParenthesizedNumericSequence: numericSpec("parenthesized"),
  CJKCircledNumericSequence: numericSpec("cjk_circled"),
  // MN 112 "Positional numeral systems (extended)".
  ThaiNumericSequence: numericSpec("thai"),
  DevanagariNumericSequence: numericSpec("devanagari"),
  BengaliNumericSequence: numericSpec("bengali"),
  KhmerNumericSequence: numericSpec("khmer"),
  LaoNumericSequence: numericSpec("lao"),
  MyanmarNumericSequence: numericSpec("myanmar"),
  // The extended Arabic-Indic digits are a right-to-left sequence.
  ExtendedArabicNumericSequence: {
    type: "NumericSequence",
    properties: { initial_value: 1, increment: 1, format: "extended_arabic", char_direction: "rtl" },
  },
  // MN 112 "Letter-numeral traditions".
  ArmenianNumericSequence: numericSpec("armenian"),
  GeorgianNumericSequence: numericSpec("georgian"),
  EthiopicNumericSequence: numericSpec("ethiopic"),
  // MN 112 "Ledger numerals".
  ChineseLedgerNumericSequence: numericSpec("chinese_ledger"),
  ChineseLedgerFinancialNumericSequence: numericSpec("chinese_ledger_financial"),
  CyrillicUpperCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...CYRILLIC_UPPER], expansion_rule: "prepend_prefix" },
  },
  CyrillicLowerCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...CYRILLIC_LOWER], expansion_rule: "prepend_prefix" },
  },
  GreekUpperCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...GREEK_UPPER], expansion_rule: "prepend_prefix" },
  },
  GreekLowerCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...GREEK_LOWER], expansion_rule: "prepend_prefix" },
  },
  HebrewNumericSequence: {
    type: "CharacterSequence",
    properties: { characters: [...HEBREW], expansion_rule: "prepend_prefix" },
  },
  KatakanaIrohaCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...KATAKANA_IROHA], expansion_rule: "prepend_prefix" },
  },
  KatakanaCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...KATAKANA], expansion_rule: "prepend_prefix" },
  },
  HangulCharacterSequence: {
    type: "CharacterSequence",
    properties: { characters: [...HANGUL], expansion_rule: "prepend_prefix" },
  },
  // The Arabic abjad is a right-to-left sequence.
  ArabicAbjadCharacterSequence: {
    type: "CharacterSequence",
    properties: {
      characters: [...ARABIC_ABJAD],
      expansion_rule: "prepend_prefix",
      char_direction: "rtl",
    },
  },
};

// The default registry (lib/kaleidl/sequences/registry.rb): the
// thirty-four built-in sequences a LADL-compliant runtime must provide,
// as resolved instances — the fifteen the published spec requires, the
// enclosed, positional, letter-numeral and ledger families its
// sequences amendment rules on, and the national standards character
// sequences (Cyrillic, Greek, Hebrew, the two kana syllabaries, Hangul
// and the Arabic abjad). Sharing them across labellers is safe —
// sequence evaluation is a pure position→string function with no
// internal counter, and the engine treats the instances as read-only
// (the gem memoizes the same registry).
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

// Labeling formats: renders a 1-based numeric value in a particular
// alphanumeric system (MN 112 "labeling format"; the gem's
// Sequences::Formatters.format). Raises on an unknown format or a
// non-positive value.
export const Formatters = {
  format(fmt: string, number: number): string {
    if (number < 1) {
      throw new ResolutionError(`sequence value must be positive, got ${number}`);
    }
    switch (fmt) {
      case "decimal": return String(number);
      case "roman_upper": return Formatters.roman(number);
      case "roman_lower": return Formatters.roman(number).toLowerCase();
      case "alpha_upper": return Formatters.alpha(number);
      case "alpha_lower": return Formatters.alpha(number).toLowerCase();
      case "arabic_indic": return Formatters.positional(0x0660, number);
      case "thai": return Formatters.positional(0x0e50, number);
      case "devanagari": return Formatters.positional(0x0966, number);
      case "bengali": return Formatters.positional(0x09e6, number);
      case "khmer": return Formatters.positional(0x17e0, number);
      case "lao": return Formatters.positional(0x0ed0, number);
      case "myanmar": return Formatters.positional(0x1040, number);
      case "extended_arabic": return Formatters.positional(0x06f0, number);
      case "circled": return Formatters.circled(number);
      case "parenthesized": return Formatters.parenthesized(number);
      case "cjk_circled": return Formatters.cjkCircled(number);
      case "armenian": return Formatters.additive(number, ARMENIAN);
      case "georgian": return Formatters.additive(number, GEORGIAN);
      case "ethiopic": return Formatters.ethiopic(number);
      case "chinese":
      case "japanese":
      case "korean":
      case "chinese_ledger":
      case "chinese_ledger_financial":
        return Formatters.eastAsian(fmt, number);
      default:
        throw new ResolutionError(`unknown labeling format: ${JSON.stringify(fmt)}`);
    }
  },

  // The positional numeral systems are digit mappings of the decimal
  // positional system (MN 112 "Positional numeral systems (extended)"):
  // each carries the same compounding behavior as the decimal digits and
  // differs only in the code point its zero sits at.
  positional(zero: number, number: number): string {
    let out = "";
    for (const ch of String(number)) {
      const digit = ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48 : 0;
      out += String.fromCharCode(zero + digit);
    }
    return out;
  },

  // The greedy descending additive algorithm — the Roman-numeral
  // algorithm, shared by every additive letter-numeral tradition: the
  // largest table value not above the remainder is emitted and
  // subtracted. A value above the table's largest entry therefore repeats
  // that entry (4000 = MMMM), which is how the traditions without a mark
  // above their top letter extend.
  additive(number: number, table: [number, string][]): string {
    let out = "";
    let n = number;
    for (const [value, letters] of table) {
      while (n >= value) { out += letters; n -= value; }
    }
    return out;
  },

  roman(number: number): string {
    return Formatters.additive(number, ROMAN);
  },

  alpha(number: number): string {
    return Formatters.digits(number, 26).map((d) => String.fromCharCode(64 + d)).join("");
  },

  eastAsian(fmt: string, number: number): string {
    const grammar = CJK[fmt];
    const units = grammar.units;
    const markers = [grammar.thousand, grammar.hundred, grammar.ten];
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
        if (emptyPosition && grammar.zeroOnEmptyPosition) {
          out += units[0];
        }
        emptyPosition = false;
        if (position < 3) {
          out += Formatters.compound(
            units,
            digit,
            markers[position],
            position === 2 && !grammar.mandatoryUnitOnTens,
          );
        } else {
          out += units[digit];
        }
      }
      const groupIndex = groups.length - index - 1;
      if (groupIndex > 0) {
        out += grammar.groups[Math.min(groupIndex - 1, grammar.groups.length - 1)];
      }
    }
    return out;
  },

  // Enclosed numerals (MN 112 "Enclosed sequences"): the enclosed forms
  // cover a fixed range and the sequence falls back past it — to the
  // plain decimal for the circled (beyond 50) and parenthesized (beyond
  // 20) forms, and to the Chinese compound numerals for the circled CJK
  // forms (beyond 10).
  enclosed(codePoint: number): string {
    return String.fromCharCode(codePoint);
  },

  // Circled decimal numbers: ① … ⑳ (U+2460–U+2473), then the extended
  // circled forms ㉑ … ㉟ (U+3251–U+325F) and ㊱ … ㊿ (U+32B1–U+32BF),
  // then plain decimals.
  circled(number: number): string {
    if (number >= 1 && number <= 20) return Formatters.enclosed(0x2460 + (number - 1));
    if (number >= 21 && number <= 35) return Formatters.enclosed(0x3251 + (number - 21));
    if (number >= 36 && number <= 50) return Formatters.enclosed(0x32b1 + (number - 36));
    return String(number);
  },

  // Decimal numbers in parentheses: ⑴ … ⒇ (U+2474–U+2487), then the
  // plain decimal in ordinary parentheses — (21), (22).
  parenthesized(number: number): string {
    if (number >= 1 && number <= 20) return Formatters.enclosed(0x2474 + (number - 1));
    return `(${number})`;
  },

  // Circled CJK numerals: ㊀ … ㊉ (U+3280–U+3289), then the plain
  // Chinese compound numerals — 十一, 十二.
  cjkCircled(number: number): string {
    if (number >= 1 && number <= 10) return Formatters.enclosed(0x3280 + (number - 1));
    return Formatters.eastAsian("chinese", number);
  },

  // Ethiopic numerals, the huēta tradition (MN 112 "Letter-numeral
  // traditions"): units ፩–፱ (U+1369–U+1371), tens ፲–፺ (U+1372–U+137A),
  // the hundred mark ፻ (U+137B) and the ten-thousand mark ፼ (U+137C).
  // Tens precede units (፲፩ = 11); a mark carries the count before it,
  // the bare mark standing for one — ፻ = 100, ፪፻ = 200, ፲፻ = 1000,
  // ፼ = 10000 — as in CLDR's `%ethiopic` rules.
  ethiopic(number: number): string {
    if (number >= 10_000) return Formatters.ethiopicMark(number, 10_000, 0x137c);
    if (number >= 100) return Formatters.ethiopicMark(number, 100, 0x137b);
    let out = "";
    const tens = Math.floor(number / 10);
    if (tens > 0) out += Formatters.ethiopicDigit(0x1372, tens);
    const ones = number % 10;
    if (ones > 0) out += Formatters.ethiopicDigit(0x1369, ones);
    return out;
  },

  // The Ethiopic mark composition: the count before `mark` — spelled out
  // again, and omitted when it is one — then the remainder.
  ethiopicMark(number: number, scale: number, mark: number): string {
    const count = Math.floor(number / scale);
    let out = "";
    if (count > 1) out += Formatters.ethiopic(count);
    out += String.fromCharCode(mark);
    const rest = number % scale;
    if (rest > 0) out += Formatters.ethiopic(rest);
    return out;
  },

  ethiopicDigit(base: number, digit: number): string {
    return String.fromCharCode(base + digit - 1);
  },

  compound(units: string[], count: number, marker: string, dropSingleUnit: boolean): string {
    const prefix = count === 1 && dropSingleUnit ? "" : units[count];
    return `${prefix}${marker}`;
  },

  // Bijective (spreadsheet-style) decomposition of a 1-based number
  // into digits of the given radix.
  digits(number: number, radix: number): number[] {
    const digits: number[] = [];
    let n = number;
    while (n > 0) {
      n -= 1;
      digits.unshift((n % radix) + 1);
      n = Math.floor(n / radix);
    }
    return digits;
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
  position: number | null;
  rawValue: string | null;
  parentHier: string | null;
  parentEntry: Entry | null;
  hierarchical: string | null;
  local: string | null;
  global: string | null;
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

function joinHierarchical(
  parentHier: string | null,
  raw: string | null,
  separator = ".",
): string | null {
  if (parentHier && raw === null) return parentHier;
  if (parentHier === null) return raw;
  return `${parentHier}${separator}${raw}`;
}

export class Engine {
  labels = new Map<string, Label>();
  readonly resolved: Resolver;
  private labelsInput: Record<string, string>;
  private plan: Entry[] = [];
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
    this.totals = new Map();
    this.counts = new Map();
    this.labels = new Map();
    this._result = new Result();
    this.walk(tree, []);
    this.render();
    return this;
  }

  private walk(element: Element, ancestors: Frame[]): void {
    const [labeller, contextName, labelCarrier] =
      this.resolveOwnLabel(element, ancestors);
    const association = this.nearestAssociation(element, ancestors);
    const frame: Frame = { element, declared: element.context, entry: null };
    if (labeller) {
      frame.entry = this.planElement(
        element, labeller, contextName!, labelCarrier, association, ancestors,
      );
    }
    ancestors.push(frame);
    for (const child of element.children ?? []) this.walk(child, ancestors);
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
  ): Entry {
    const parent = this.findParentEntry(labeller, ancestors);
    const parentHier = parent ? parent.hierarchical : null;
    // MN 112 Labeller#hierarchical_separator: the separator written
    // after the parent entry's labeller value in the hierarchical path
    // (default "."). A lettered-part labeller declares " ".
    const sepValue = parent
      ? parent.labeller.properties?.hierarchical_separator
      : undefined;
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
      position,
      rawValue: raw,
      parentHier,
      parentEntry: parent,
      hierarchical: joinHierarchical(parentHier, raw, hierarchicalSeparator),
      local: null,
      global: null,
    };
    if (scopeAssociation && scopeAssociation.element === element) {
      scopeAssociation.entry = entry;
      entry.carrierEntry = entry;
    }
    this.plan.push(entry);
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
    const key = `${objectId(carrier.element)}\u0000` +
      `${this.resolved.instanceNameOf(labeller)}\u0000${parentHier ?? ""}`;
    return key;
  }

  private incrementCounter(
    carrier: Frame,
    labeller: Instance,
    parentHier: string | null,
  ): number {
    const key = this.counterKey(carrier, labeller, parentHier);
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
    const key = this.counterKey(carrier, labeller, parentHier);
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

  private render(): void {
    for (const entry of this.plan) {
      const labeller = entry.labeller;
      const key = `${entry.carrierObjectId}\u0000` +
        `${entry.labellerName}\u0000${entry.parentHier ?? ""}`;
      // The template conditions count the elements labeled per
      // counter key, explicit numbers included.
      const total = this.counts.get(key) ?? 1;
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
      // The full Label surface (Engine#build_label): the rendered
      // forms plus the values the walk captured — the hierarchical
      // path, the sequence value, the context position and the
      // labeller's model id.
      const label: Label = {
        value: entry.local!,
        reference: entry.global!,
        hierarchical: entry.hierarchical,
        sequenceValue: entry.rawValue,
        // An explicit-numbered element takes no sequence position.
        position: entry.position ?? undefined,
        labellerId: ref(labeller, "id") || null,
        contentElement: entry.element.id || null,
      };
      this._result.add(label, entry.element);
      if (entry.element.id) {
        this.labels.set(entry.element.id, label);
      }
    }
  }

  private templates(labeller: Instance, key: string): Instance[] {
    return refs(labeller, key)
      .map((n) => this.resolved.profile.instances[n])
      .filter((t): t is Instance => t != null);
  }
}
