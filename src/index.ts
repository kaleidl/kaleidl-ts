/**
 * kaleidl — MN 112 labeling engine (TypeScript port of the Ruby kaleidl
 * reference). Conformance contract: metanorma/ladl-testsuite.
 *
 * Faithful port of Ladl::Runtime::Engine: the element's label resolves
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

  constructor(init?: Partial<Element>) {
    this.type = init?.type ?? "";
    this.id = init?.id ?? "";
    this.context = init?.context ?? null;
    this.children = init?.children ?? [];
    this.definition = init?.definition ?? null;
    this.number = init?.number ?? null;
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
  /** The ancestor-chain path (parents nearest-out) joined with ".". */
  hierarchical?: string | null;
  /** The resolved sequence value at the element's position. */
  sequenceValue?: string | null;
  /** The 1-based position of the element in its context; undefined
   *  for an element carrying an explicit number (it takes no
   *  sequence position). */
  position?: number;
  /** The model id of the labeller that produced this label. */
  labellerId?: string | null;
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

const PLACEHOLDER = /%pn|%parent|%self|%n|\{([A-Za-z][A-Za-z0-9_]*)\}/g;


// Label catalog values are Fluent message patterns (metanorma/
// fluent-min semantics): `{ $var }` placeables bind from the labeller
// bindings, `{ message }` references resolve within the catalog
// (default vocabulary + host labels), depth is bounded, and a missing
// variable renders as its own literal `{ name }`.
export const FLUENT_MAX_DEPTH = 5;

export function messageTable(bindings: Record<string, any>): Record<string, string> {
  return { ...LABEL_VOCABULARY, ...(bindings.labels ?? {}) };
}

export function resolveMessage(value: string, bindings: Record<string, any>, depth = 0): string {
  if (depth > FLUENT_MAX_DEPTH) throw new ResolutionError("catalog message nesting too deep");
  let out = "";
  let i = 0;
  while (i < value.length) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length && "{}\\".includes(value[i + 1])) {
      out += value[i + 1];
      i += 2;
      continue;
    }
    if (ch === "{") {
      const end = value.indexOf("}", i);
      if (end < 0) { out += ch; i += 1; continue; }
      const inner = value.slice(i + 1, end).trim();
      if (inner.startsWith("$")) {
        const name = inner.slice(1).trim();
        const v = bindings[name];
        out += v == null ? `{${name}}` : String(v);
      } else {
        const ref = messageTable(bindings)[inner];
        if (ref == null) {
          throw new ResolutionError(`catalog message references unknown message ${JSON.stringify(inner)}`);
        }
        out += resolveMessage(ref, bindings, depth + 1);
      }
      i = end + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function render(pattern: string, bindings: Record<string, any>): string {
  return pattern.replace(PLACEHOLDER, (token, key) => {
    if (
      token === "%n" || token === "%pn" ||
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

export function loadProfile(text: string): Profile {
  const data = yaml.load(text) as any;
  const entries = data?.instances;
  if (!Array.isArray(entries)) {
    throw new ParseError("profile must be a mapping with an instances list");
  }
  const instances: Record<string, Instance> = {};
  for (const entry of entries) {
    if (!entry.name || !entry.type) {
      throw new ParseError(`instance needs name and type: ${JSON.stringify(entry)}`);
    }
    instances[entry.name] = {
      name: entry.name,
      type: entry.type,
      properties: entry.properties ?? {},
    };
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
};

// The default registry (lib/kaleidl/sequences/registry.rb): the
// fifteen built-in sequences a LADL-compliant runtime must provide, as
// resolved instances. Sharing them across labellers is safe — sequence
// evaluation is a pure position→string function with no internal
// counter, and the engine treats the instances as read-only (the gem
// memoizes the same registry).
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

const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";

// Labeling formats: renders a 1-based numeric value in a particular
// alphanumeric system (MN 112 "labeling format").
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
      case "arabic_indic": {
        let out = "";
        for (const ch of String(number)) {
          const d = ch.charCodeAt(0) - 48;
          out += d >= 0 && d <= 9 ? ARABIC_INDIC_DIGITS[d] : ch;
        }
        return out;
      }
      case "chinese":
      case "japanese":
      case "korean":
        return Formatters.eastAsian(fmt, number);
      default:
        throw new ResolutionError(`unknown labeling format: ${JSON.stringify(fmt)}`);
    }
  },

  roman(number: number): string {
    const pairs: [number, string][] = [
      [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"],
      [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"],
      [5, "V"], [4, "IV"], [1, "I"],
    ];
    let out = "";
    let n = number;
    for (const [value, letters] of pairs) {
      while (n >= value) { out += letters; n -= value; }
    }
    return out;
  },

  alpha(number: number): string {
    return Formatters.digits(number, 26).map((d) => String.fromCharCode(64 + d)).join("");
  },

  eastAsian(fmt: string, number: number): string {
    const units = Formatters.cjkUnits[fmt];
    const smallTen = Formatters.cjkSmallTen[fmt];
    const smallHundred = Formatters.cjkSmallHundred[fmt];
    const smallThousand = Formatters.cjkSmallThousand[fmt];
    const thousands = Math.floor(number / 1000);
    const restThousands = number % 1000;
    const hundreds = Math.floor(restThousands / 100);
    const restHundreds = restThousands % 100;
    const tens = Math.floor(restHundreds / 10);
    const ones = restHundreds % 10;
    let out = "";
    if (thousands > 0) out += Formatters.compound(units, thousands, smallThousand, false);
    if (hundreds > 0) out += Formatters.compound(units, hundreds, smallHundred, false);
    if (tens > 0) out += Formatters.compound(units, tens, smallTen, true);
    if (ones > 0) out += units[ones];
    return out;
  },

  cjkUnits: {
    chinese: ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
    japanese: ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"],
    korean: ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"],
  } as Record<string, string[]>,
  cjkSmallTen: { chinese: "十", japanese: "十", korean: "십" } as Record<string, string>,
  cjkSmallHundred: { chinese: "百", japanese: "百", korean: "백" } as Record<string, string>,
  cjkSmallThousand: { chinese: "千", japanese: "千", korean: "천" } as Record<string, string>,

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
    for (const inst of Object.values(profile.instances)) {
      if (inst.type !== "Labeller") continue;
      const context = ref(inst, "context");
      if (!context) {
        throw new ResolutionError(`labeller ${inst.name} declares no context`);
      }
      this.nameOf.set(inst, inst.name);
      if (!this.labellersByContext.has(context)) {
        this.labellersByContext.set(context, new Map());
      }
      this.labellersByContext
        .get(context)!.set(inst.properties?.type, inst);
    }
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

function joinHierarchical(parentHier: string | null, raw: string | null): string | null {
  if (parentHier && raw === null) return parentHier;
  if (parentHier === null) return raw;
  return `${parentHier}.${raw}`;
}

export class Engine {
  labels = new Map<string, Label>();
  private resolved: Resolver;
  private labelsInput: Record<string, string>;
  private plan: Entry[] = [];
  /// The last position taken per counter key (an all-digit explicit
  /// number moves it, so the next sibling follows on from it).
  private totals = new Map<string, number>();
  /// Elements labeled per counter key, explicit numbers included:
  /// what the template conditions count.
  private counts = new Map<string, number>();
  private _result = new Result();

  constructor(profile: Profile, labels?: Record<string, string>) {
    this.resolved = new Resolver(profile);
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
      hierarchical: joinHierarchical(parentHier, raw),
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
