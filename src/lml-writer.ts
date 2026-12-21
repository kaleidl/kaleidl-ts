/**
 * LML serialization — write a loaded profile back to the canonical LML
 * realization (the inverse of loadProfile / loadLml). The output uses
 * `instance Name < Type { ... }` headers, `ref:(Name)` references,
 * quoted strings, integers, bracketed arrays, inline blocks and a
 * prose block for a multiline definition.
 */
import type { Instance, Profile } from "./index.js";

function isRef(value: unknown): value is { ref: string } {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === "ref" &&
    typeof (value as { ref: unknown }).ref === "string"
  );
}

function quote(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function formatValue(value: unknown): string {
  if (typeof value === "string") return quote(value);
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new Error(`kaleidl: cannot serialize non-integer number ${value}`);
    }
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(formatValue).join(", ")}]`;
  }
  if (isRef(value)) return `ref:(${value.ref})`;
  if (value != null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return `{ ${entries.map(([key, nested]) => `${key} = ${formatValue(nested)}`).join(" ")} }`;
  }
  throw new Error(`kaleidl: cannot serialize ${typeof value} attribute`);
}

export function writeInstance(instance: Instance): string {
  const lines = [`instance ${instance.name} < ${instance.type} {`];
  for (const [key, value] of Object.entries(instance.properties ?? {})) {
    if (value === undefined) continue;
    if (key === "definition" && typeof value === "string" && value.includes("\n")) {
      lines.push(`  definition {\n${value}\n  }`);
      continue;
    }
    lines.push(`  ${key} = ${formatValue(value)}`);
  }
  lines.push("}");
  return lines.join("\n");
}

/** Serialize a loaded profile to the canonical LML document. */
export function profileToLml(profile: Profile): string {
  const body = Object.values(profile.instances).map(writeInstance).join("\n\n");
  return `${body}\n`;
}
