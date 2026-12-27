/**
 * Profile lint (kaleidl/kaleidl-rs#101): the findings a reviewer wants
 * before a profile ships, computed from the profile alone — the same
 * checks and codes as the core's `kaleidl::lint`: instances no path from
 * the style reaches, contexts no labeller labels in, labellers without a
 * template, duplicate labeller ids, and sequences shadowing a built-in.
 */
import { BUILTIN_SEQUENCE_SPECS, ref, refs, type Instance, type Profile } from "./index.js";

export interface Finding {
  /** The check's stable code. */
  code: string;
  /** `error` — labeling an element the finding is about fails; `warning`
   * — a house-style smell. */
  severity: "error" | "warning";
  /** The instance the finding names, when it is about one. */
  instance: string | null;
  message: string;
}

/** The properties whose values name other instances (as `{ref:}` objects
 * or plain strings) — the references reachability walks. A style's
 * `labellers` list may name a labeller by its `id` property instead
 * (`id:clause_labeller`). */
const REFERENCE_KEYS = [
  "labellers",
  "contexts",
  "templates",
  "sequences",
  "elements",
  "labels",
  "parent",
  "context",
  "sequence",
  "template",
  "global_template",
  "label",
];

/** Every `{ ref: "Name" }` in a property tree, at any depth. */
function collectRefs(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectRefs(item, out);
    return;
  }
  if (value == null || typeof value !== "object") return;
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length === 1 && keys[0] === "ref" && typeof (value as { ref: unknown }).ref === "string") {
    out.push((value as { ref: string }).ref);
    return;
  }
  for (const nested of Object.values(value as Record<string, unknown>)) collectRefs(nested, out);
}

/** Every reference an instance carries: the `{ref:}` objects anywhere in
 * its properties, plus the plain strings under the reference keys. */
function references(instance: Instance): string[] {
  const out: string[] = [];
  collectRefs(instance.properties, out);
  for (const key of REFERENCE_KEYS) {
    const value = instance.properties?.[key];
    if (value == null) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string") out.push(item);
    }
  }
  return out;
}

/** The names of the instances reachable from the LabelStyle through
 * references; null when the profile declares no style (nothing is
 * reported as dead then). */
function reached(profile: Profile): Set<string> | null {
  const styles = Object.values(profile.instances).filter((instance) => instance.type === "LabelStyle");
  if (styles.length === 0) return null;
  const reached = new Set<string>();
  const queue = styles.map((style) => style.name);
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (reached.has(name)) continue;
    reached.add(name);
    const instance = profile.instances[name];
    if (!instance) continue;
    for (const reference of references(instance)) {
      const target = reference.startsWith("id:")
        ? Object.values(profile.instances).find(
            (candidate) =>
              candidate.type === "Labeller" && candidate.properties?.id === reference.slice(3),
          )?.name
        : profile.instances[reference]
          ? reference
          : undefined;
      if (target) queue.push(target);
    }
  }
  return reached;
}

/** Lints a loaded profile: the findings ordered most severe first, then
 * by the instance they name and the check code. */
export function lint(profile: Profile): Finding[] {
  const findings: Finding[] = [];
  const reachedNames = reached(profile);
  if (reachedNames) {
    for (const instance of Object.values(profile.instances)) {
      if (!reachedNames.has(instance.name)) {
        findings.push({
          code: "unreachable_instance",
          severity: "warning",
          instance: instance.name,
          message: `${instance.type} ${JSON.stringify(instance.name)} is not reachable from the style — no context, labeller or template references it`,
        });
      }
    }
  }
  const labellers = Object.values(profile.instances).filter((instance) => instance.type === "Labeller");
  const labeledContexts = new Set<string>();
  for (const labeller of labellers) {
    const context = ref(labeller, "context");
    if (context) labeledContexts.add(context);
  }
  for (const instance of Object.values(profile.instances)) {
    if (instance.type === "LabelContext" && !labeledContexts.has(instance.name)) {
      findings.push({
        code: "context_without_labeller",
        severity: "warning",
        instance: instance.name,
        message: `label context ${JSON.stringify(instance.name)} has no labeller bound to it — an element declaring it takes the nearest ancestor's label`,
      });
    }
    if (instance.type === "Labeller" && refs(instance, "template").length === 0) {
      findings.push({
        code: "labeller_without_template",
        severity: "error",
        instance: instance.name,
        message: `labeller ${JSON.stringify(instance.name)} has no label template — labeling an element it labels fails`,
      });
    }
    if (
      (instance.type === "NumericSequence" || instance.type === "CharacterSequence") &&
      Object.prototype.hasOwnProperty.call(BUILTIN_SEQUENCE_SPECS, instance.name)
    ) {
      findings.push({
        code: "sequence_shadows_builtin",
        severity: "warning",
        instance: instance.name,
        message: `sequence ${JSON.stringify(instance.name)} shadows the built-in sequence of the same name`,
      });
    }
  }
  const seen = new Map<string, string>();
  for (const labeller of labellers) {
    const id = labeller.properties?.id;
    if (typeof id !== "string") continue;
    const first = seen.get(id);
    if (first !== undefined) {
      findings.push({
        code: "duplicate_labeller_id",
        severity: "warning",
        instance: labeller.name,
        message: `labeller id ${JSON.stringify(id)} is also declared by ${JSON.stringify(first)} — a label's labeller_id does not say which labeller assigned it`,
      });
    } else {
      seen.set(id, labeller.name);
    }
  }
  const rank = (severity: string) => (severity === "error" ? 0 : 1);
  return findings.sort(
    (a, b) =>
      rank(a.severity) - rank(b.severity) ||
      (a.instance ?? "").localeCompare(b.instance ?? "") ||
      a.code.localeCompare(b.code),
  );
}
