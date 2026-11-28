/**
 * ladl-ts: MN 112 labeling engine (TypeScript port of the Ruby ladl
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
 */
import * as fs from "node:fs";
import * as yaml from "js-yaml";

export interface Instance {
  name: string;
  type: string;
  properties: Record<string, any>;
}

export interface Profile {
  instances: Record<string, Instance>;
}

export interface Element {
  type: string;
  id: string;
  context?: string | null;
  children?: Element[];
}

export interface Label {
  value: string;
  reference: string;
}

export class ResolutionError extends Error {}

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
    if (key in labels) return String(labels[key]);
    if (key in LABEL_VOCABULARY) return LABEL_VOCABULARY[key];
    throw new ResolutionError(
      `template ${JSON.stringify(bindings.pattern)} uses {${key}} ` +
        "but the key is in neither the labels dictionary nor the " +
        "default vocabulary",
    );
  });
}

export function loadProfile(text: string): Profile {
  const data = yaml.load(text) as any;
  const entries = data?.instances;
  if (!Array.isArray(entries)) {
    throw new Error("profile must be a mapping with an instances list");
  }
  const instances: Record<string, Instance> = {};
  for (const entry of entries) {
    if (!entry.name || !entry.type) {
      throw new Error(`instance needs name and type: ${JSON.stringify(entry)}`);
    }
    instances[entry.name] = {
      name: entry.name,
      type: entry.type,
      properties: entry.properties ?? {},
    };
  }
  return { instances };
}

export function loadProfileFile(path: string): Profile {
  return loadProfile(fs.readFileSync(path, "utf-8"));
}

function romanUpper(n: number): string {
  const table: [number, string][] = [
    [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  for (const [value, glyph] of table) {
    while (n >= value) { out += glyph; n -= value; }
  }
  return out;
}

function alphaUpper(n: number): string {
  let out = "";
  while (n > 0) {
    const quotient = Math.floor((n - 1) / 26);
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = quotient;
  }
  return out;
}

function renderSequence(sequenceRef: string, n: number): string {
  if (sequenceRef.startsWith("AlphaUpper")) return alphaUpper(n);
  if (sequenceRef.startsWith("AlphaLower")) return alphaUpper(n).toLowerCase();
  if (sequenceRef.startsWith("RomanUpper")) return romanUpper(n);
  if (sequenceRef.startsWith("RomanLower")) return romanUpper(n).toLowerCase();
  return String(n);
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
  position: number;
  rawValue: string | null;
  parentHier: string | null;
  parentEntry: Entry | null;
  hierarchical: string | null;
  local: string | null;
  global: string | null;
}

function conditionHolds(condition: any, total: number): boolean {
  if (!condition) return false;
  if (condition.type === "element_count_gt") return total > condition.threshold;
  if (condition.type === "element_count_lt") return total < condition.threshold;
  return false;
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
  private totals = new Map<string, number>();

  constructor(profile: Profile, labels?: Record<string, string>) {
    this.resolved = new Resolver(profile);
    this.labelsInput = labels ?? {};
  }

  label(tree: Element): this {
    this.plan = [];
    this.totals = new Map();
    this.labels = new Map();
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
    const position = this.incrementCounter(
      labelCarrier!, labeller, parentHier,
    );
    const raw = this.sequenceRaw(labeller, position);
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

  private incrementCounter(
    carrier: Frame,
    labeller: Instance,
    parentHier: string | null,
  ): number {
    const key = `${objectId(carrier.element)} ` +
      `${this.resolved.instanceNameOf(labeller)} ${parentHier ?? ""}`;
    const n = (this.totals.get(key) ?? 0) + 1;
    this.totals.set(key, n);
    return n;
  }

  private sequenceRaw(labeller: Instance, position: number): string | null {
    const sequence = ref(labeller, "sequence");
    if (!sequence) return null;
    return renderSequence(sequence, position);
  }

  private render(): void {
    for (const entry of this.plan) {
      const labeller = entry.labeller;
      const key = `${entry.carrierObjectId} ` +
        `${entry.labellerName} ${entry.parentHier ?? ""}`;
      const total = this.totals.get(key) ?? 1;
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
      if (entry.element.id) {
        this.labels.set(entry.element.id, {
          value: entry.local!,
          reference: entry.global!,
        });
      }
    }
  }

  private templates(labeller: Instance, key: string): Instance[] {
    return refs(labeller, key)
      .map((n) => this.resolved.profile.instances[n])
      .filter((t): t is Instance => t != null);
  }
}
