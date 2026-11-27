/**
 * ladl-ts: MN 112 labeling engine (TypeScript port of the Ruby ladl
 * reference). Conformance contract: metanorma/ladl-testsuite.
 *
 * Thin evaluator over the declared context associations: a labeller's
 * counter anchors at its declared context frame, %pn is the path of its
 * parent labeller's frame, templates render %n, %pn, %parent, %self.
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
  context?: string;
  children?: Element[];
}

export interface Label {
  value: string;
  reference: string;
}

interface Frame {
  element: Element;
  contextRef: string;
  labeller: Instance | null;
  anchor: Frame | null;
  path: string;
  value: string;
  global: string;
  raw: string;
}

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

function render(pattern: string, bindings: Record<string, string>): string {
  return pattern.replace(PLACEHOLDER, (token, key) => {
    if (token === "%n") return bindings.n ?? "";
    if (token === "%pn") return bindings.pn ?? "";
    if (token === "%parent") return bindings.parent ?? "";
    if (token === "%self") return bindings.self ?? "";
    return bindings.labels?.[key] ?? `{${key}}`;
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

function alpha(n: number): string {
  let out = "";
  while (n > 0) { n -= 1; out = String.fromCharCode(65 + (n % 26)) + out; n = Math.floor(n / 26); }
  return out;
}

function renderSequence(sequenceRef: string, n: number): string {
  if (sequenceRef.startsWith("AlphaUpper")) return alpha(n);
  if (sequenceRef.startsWith("AlphaLower")) return alpha(n).toLowerCase();
  if (sequenceRef.startsWith("RomanUpper")) return romanUpper(n);
  if (sequenceRef.startsWith("RomanLower")) return romanUpper(n).toLowerCase();
  return String(n);
}

function contextChain(contextRef: string, profile: Profile): string[] {
  const chain: string[] = [contextRef];
  const seen = new Set([contextRef]);
  let current = contextRef;
  while (current) {
    const instance = profile.instances[current];
    if (!instance) break;
    current = ref(instance, "parent");
    if (current && !seen.has(current)) { chain.push(current); seen.add(current); }
  }
  return chain.filter(Boolean);
}

function selectTemplate(
  templateRefs: string[],
  profile: Profile,
  total: number,
): string | null {
  for (const refName of templateRefs) {
    const candidate = profile.instances[refName];
    if (!candidate) continue;
    const condition = candidate.properties.condition;
    if (condition) {
      if (condition.type === "element_count_gt" && !(total > condition.threshold)) continue;
      if (condition.type === "element_count_lt" && !(total < condition.threshold)) continue;
    }
    return candidate.properties.pattern ?? null;
  }
  return null;
}

export class Engine {
  labels = new Map<string, Label>();
  private counters = new Map<string, number>();
  private frames: Frame[] = [];

  constructor(private profile: Profile) {}

  label(tree: Element): this {
    this.walk(tree, [], 0);
    return this;
  }

  private candidates(element: Element): Instance[] {
    return Object.values(this.profile.instances).filter(
      (i) => i.type === "Labeller" && i.properties.type === element.type,
    );
  }

  private walk(element: Element, ancestors: Frame[], depth: number): void {
    const contextRef = element.context ??
      ancestors[ancestors.length - 1]?.contextRef ?? "";
    const candidates = this.candidates(element);
    let labeller: Instance | null = null;
    if (candidates.length) {
      // The first context in the element's declared context chain (the
      // declared context itself, then its ancestors nearest-first) whose
      // labeller binds the element's type wins — the Ruby association-
      // chain rule. A labeller whose context is absent from the chain
      // never binds.
      const declaredChain = contextChain(
        element.context ?? ancestors[ancestors.length - 1]?.contextRef ?? "",
        this.profile,
      );
      const scored = candidates.map((c) => {
        const labellerContext = ref(c, "context");
        const position = declaredChain.indexOf(labellerContext);
        return { c, position: position === -1 ? declaredChain.length : position };
      });
      scored.sort((a, b) => a.position - b.position);
      labeller = scored[0].c;
    }
    const frame: Frame = {
      element, contextRef, labeller, anchor: null, path: "", value: "", global: "", raw: "",
    };
    if (labeller) {
      this.instantiate(frame, labeller, ancestors, total(element.type, ancestors));
      this.labels.set(element.id, { value: frame.raw, reference: frame.global });
    }
    ancestors.push(frame);
    for (const child of element.children ?? []) this.walk(child, ancestors, depth + 1);
    ancestors.pop();
  }

  private instantiate(
    frame: Frame,
    labeller: Instance,
    ancestors: Frame[],
    total: number,
  ): void {
    const contextFrame = this.anchor(labeller, ancestors);
    const anchorId = contextFrame
      ? `${contextFrame.contextRef}:${contextFrame.element.id}`
      : "root";
    const counterKey = `${anchorId}:${labeller.name}`;
    const n = (this.counters.get(counterKey) ?? 0) + 1;
    this.counters.set(counterKey, n);
    const value = renderSequence(ref(labeller, "sequence"), n);
    const parentRef = ref(labeller, "parent");
    let parentFrame: Frame | null = null;
    if (parentRef) {
      for (const ancestor of [...ancestors].reverse()) {
        if (ancestor.labeller?.name === parentRef) {
          parentFrame = ancestor;
          break;
        }
      }
    }
    if (!parentFrame) {
      // no declared parent labeller: the nearest enclosing labeled
      // frame supplies %parent and the %pn base
      for (const ancestor of [...ancestors].reverse()) {
        if (ancestor.labeller) { parentFrame = ancestor; break; }
      }
    }
    let parentPath = "";
    let parentGlobal = "";
    if (parentFrame) { parentPath = parentFrame.path; parentGlobal = parentFrame.global; }
    const pn = parentPath ? `${parentPath}.${value}` : value;
    frame.path = pn;
    frame.value = value;
    frame.global = parentGlobal || value;
    const localTemplate = selectTemplate(refs(labeller, "template"), this.profile, total);
    const globalTemplate = selectTemplate(refs(labeller, "global_template"), this.profile, total);
    const bindings = { n: value, pn: parentPath, parent: parentGlobal, self: pn };
    frame.raw = render(localTemplate ?? "%n", bindings);
    frame.global = render(globalTemplate ?? frame.raw, bindings);
  }

  private anchor(labeller: Instance, ancestors: Frame[]): Frame | null {
    const contextRef = ref(labeller, "context");
    for (const frame of [...ancestors].reverse()) {
      if (frame.contextRef === contextRef) return frame;
    }
    return null;
  }
}

function total(elementType: string, ancestors: Frame[]): number {
  const parent = ancestors[ancestors.length - 1]?.element;
  if (!parent) return 1;
  return (parent.children ?? []).filter((c) => c.type === elementType).length || 1;
}
