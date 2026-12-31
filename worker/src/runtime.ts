/**
 * The hosted API's runtime (kaleidl/kaleidl-ts#127): the wasm core for
 * profile loading and labeling, and the package's plain-JavaScript
 * modules for profile validation, lint and SARIF.
 *
 * A profile source (LML or YAML) is read by the core itself
 * (`WasmCore#compileProfile` — `compile_profile`, the conformance
 * implementation's reader), and the compiled form is hydrated through
 * `loadProfileCompiled` for the `Profile` instance table `lint` and the
 * instance count need. Labeling runs in the core (`WasmCore#manifest`
 * over the compiled profile) — the exact records the core's `manifest`
 * bin prints. SARIF projects the lint findings through Precono's
 * `toSarif` (`lintSarif`, the `kaleidl/sarif` export).
 */
import {
  COMPILED_PROFILE_SCHEMA,
  Element,
  loadProfileCompiled,
  ParseError,
  profileToCompiled,
  type DocumentFinding,
  type LabelError,
  type ManifestEntry,
  type Profile,
} from "../../src/index.js";
import { lint, type Finding } from "../../src/lint.js";
import { lintSarif } from "../../src/sarif.js";
import type { WasmCore } from "../../src/wasm-core.js";
import { classifyCoreError, classifyError, CoreError } from "./errors.js";

export type ProfileFormat = "lml" | "yaml";

/** One label in the `/label` response: the rendered forms of the label
 * (the CLI's `label --format json` shape, plus the hierarchical path). */
export interface LabelSummary {
  assignment: string;
  reference: string;
  hierarchical: string | null;
}

export interface LabelResponse {
  labels: Record<string, LabelSummary>;
  manifest: Record<string, ManifestEntry>;
}

export interface ValidateResponse {
  valid: boolean;
  instances?: number;
  error?: { code: string; message: string };
}

export interface ProfileInput {
  profile: string;
  format?: ProfileFormat;
  /** In-memory LML module files (relative module path → LML source),
   * compiled as an LML entry source through `compileProfileWithImports`
   * with base path ".". */
  files?: Record<string, string>;
}

export interface LabelInput extends ProfileInput {
  document: unknown;
  labels?: Record<string, string>;
}

export interface DocumentInput {
  document: unknown;
}

export interface LabelReportInput extends ProfileInput {
  document: unknown;
  labels?: Record<string, string>;
}

/** The `label-report.json` shape: labels and anchors of the elements
 * that rendered, keyed by element id in document order, and the
 * per-element failures in document/plan order. */
export interface LabelReportResponse {
  labels: Record<string, { assignment: string; reference: string }>;
  anchors: Record<string, string>;
  errors: LabelError[];
}

/** The operations the HTTP routes call. Everything is synchronous once
 * the wasm core is loaded. */
export interface WorkerRuntime {
  label(input: LabelInput): LabelResponse;
  lintDocument(input: DocumentInput): { findings: DocumentFinding[] };
  labelReport(input: LabelReportInput): LabelReportResponse;
  compile(input: ProfileInput): string;
  lint(input: ProfileInput): { findings: Finding[] };
  validate(input: ProfileInput): ValidateResponse;
  sarif(input: ProfileInput): Record<string, unknown>;
  /** Loads a profile source (LML, YAML realization or compiled envelope)
   * in the wasm core and returns the hydrated profile table — the same
   * parse the REST routes run; the MCP endpoint's LML loader. */
  profile(input: ProfileInput): Profile;
}

/** A document tree deeper than this is refused rather than overflowing
 * the stack building `Element` nodes. */
export const MAX_DOCUMENT_DEPTH = 512;

/**
 * The format a profile source is written in — the core's own detection
 * (`load_profile_source` in kaleidl-rs/wasm): a line whose trimmed
 * start is `schema:` opens the YAML realization's top-level mapping;
 * anything else is LML.
 */
export function detectFormat(source: string): ProfileFormat {
  for (const line of source.split(/\r?\n/)) {
    if (line.trimStart().startsWith("schema:")) return "yaml";
  }
  return "lml";
}

/** Whether a profile source is a `kaleidl-profile-compiled/1` envelope. */
export function isCompiledSource(source: string): boolean {
  if (!source.trimStart().startsWith("{")) return false;
  try {
    const data = JSON.parse(source);
    return isPlainObject(data) && data.schema === COMPILED_PROFILE_SCHEMA;
  } catch {
    return false;
  }
}

function coreError(error: unknown, fallback: string): unknown {
  return typeof error === "string"
    ? new CoreError(error, classifyCoreError(error, fallback))
    : error;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new ParseError(`${path}: must be a string`);
  return value;
}

function buildElement(node: unknown, path: string, depth: number): Element {
  if (!isPlainObject(node) || typeof node.type !== "string" || node.type === "") {
    throw new ParseError(`${path}: a document element is a JSON object with a type`);
  }
  if (depth > MAX_DOCUMENT_DEPTH) {
    throw new ParseError(`${path}: document nesting exceeds ${MAX_DOCUMENT_DEPTH} levels`);
  }
  const rawChildren = node.children;
  if (rawChildren !== undefined && rawChildren !== null && !Array.isArray(rawChildren)) {
    throw new ParseError(`${path}: \`children\` must be an array`);
  }
  const children = (rawChildren ?? []).map((child, index) =>
    buildElement(child, `${path}.children[${index}]`, depth + 1),
  );
  return new Element({
    type: node.type,
    id: optionalString(node.id, `${path}.id`) ?? "",
    context: optionalString(node.context, `${path}.context`),
    definition: optionalString(node.definition, `${path}.definition`),
    number: optionalString(node.number, `${path}.number`),
    target: optionalString(node.target, `${path}.target`),
    children,
  });
}

/** The content tree of a `/label` document: `{ "root": element }` or
 * the bare element (the same shapes the CLI and the core accept). */
export function buildDocument(document: unknown): Element {
  if (!isPlainObject(document)) throw new ParseError("a document is a JSON object");
  const root = "root" in document ? document.root : document;
  return buildElement(root, "document", 0);
}

export function createRuntime(core: WasmCore): WorkerRuntime {
  function parseProfile(
    source: string,
    format?: ProfileFormat,
    files?: Record<string, string>,
  ): { profile: Profile; compiled: string } {
    const compiledInput = isCompiledSource(source);
    if (files !== undefined && format === "yaml") {
      throw new ParseError(
        "`format`: \"yaml\" cannot be combined with `files`: profile modules are LML",
      );
    }
    if (format !== undefined) {
      if (compiledInput) {
        throw new ParseError(
          "`format` names the LML or YAML realization; a compiled profile envelope takes no `format`",
        );
      }
      const detected = detectFormat(source);
      if (format !== detected) {
        throw new ParseError(
          format === "yaml"
            ? "profile source is not a YAML realization (no top-level `schema:` line)"
            : "profile source is a YAML realization (top-level `schema:` line) but format is \"lml\"",
        );
      }
    }
    let compiled: string;
    if (files !== undefined) {
      // The entry source is LML whose `import "path"` directives resolve
      // against the in-memory module map, keys relative to the entry's
      // directory (".").
      try {
        compiled = core.compileProfileWithImports(source, files);
      } catch (error) {
        throw coreError(error, "KALEIDL_PARSE_ERROR");
      }
    } else if (compiledInput) {
      // Re-emit the canonical compiled envelope (the exact bytes the core
      // writes, which `WasmCore#manifest` recognizes as compiled).
      compiled = profileToCompiled(loadProfileCompiled(source));
    } else {
      try {
        compiled = core.compileProfile(source);
      } catch (error) {
        throw coreError(error, "KALEIDL_PARSE_ERROR");
      }
    }
    // The compiled form is the core's parsed instance table; hydrating it
    // through the pure module keeps the validation the loaders apply.
    const profile = loadProfileCompiled(compiled);
    return { profile, compiled };
  }

  return {
    label(input: LabelInput): LabelResponse {
      const { compiled } = parseProfile(input.profile, input.format, input.files);
      const tree = buildDocument(input.document);
      let manifest: Record<string, ManifestEntry>;
      try {
        manifest = core.manifest(compiled, tree, input.labels ?? {});
      } catch (error) {
        throw coreError(error, "KALEIDL_ERROR");
      }
      const labels: Record<string, LabelSummary> = {};
      for (const [id, entry] of Object.entries(manifest)) {
        labels[id] = {
          assignment: entry.assignment,
          reference: entry.reference,
          hierarchical: entry.hierarchical ?? null,
        };
      }
      return { labels, manifest };
    },

    lintDocument(input: DocumentInput): { findings: DocumentFinding[] } {
      const tree = buildDocument(input.document);
      try {
        return { findings: core.lintDocument(tree) };
      } catch (error) {
        throw coreError(error, "KALEIDL_ERROR");
      }
    },

    labelReport(input: LabelReportInput): LabelReportResponse {
      const { compiled } = parseProfile(input.profile, input.format, input.files);
      const tree = buildDocument(input.document);
      try {
        return core.labelReport(compiled, tree, input.labels ?? {});
      } catch (error) {
        throw coreError(error, "KALEIDL_ERROR");
      }
    },

    compile(input: ProfileInput): string {
      return parseProfile(input.profile, input.format, input.files).compiled;
    },

    lint(input: ProfileInput): { findings: Finding[] } {
      const { profile } = parseProfile(input.profile, input.format, input.files);
      return { findings: lint(profile) };
    },

    validate(input: ProfileInput): ValidateResponse {
      try {
        const { profile } = parseProfile(input.profile, input.format, input.files);
        return { valid: true, instances: Object.keys(profile.instances).length };
      } catch (error) {
        const classified = classifyError(error);
        if (classified.status === 400) {
          return { valid: false, error: { code: classified.code, message: classified.message } };
        }
        throw error;
      }
    },

    sarif(input: ProfileInput): Record<string, unknown> {
      const { profile } = parseProfile(input.profile, input.format, input.files);
      return lintSarif(profile);
    },

    profile(input: ProfileInput): Profile {
      return parseProfile(input.profile, input.format, input.files).profile;
    },
  };
}
