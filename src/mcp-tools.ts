/**
 * The MCP tool registry and JSON-RPC 2.0 message handler shared by the
 * stdio server (`src/mcp.ts`, `kaleidl mcp`) and the hosted Streamable
 * HTTP endpoint (`worker/src/mcp.ts`, `POST /mcp`)
 * (kaleidl/kaleidl-ts#126, kaleidl/kaleidl-ts#145,
 * kaleidl/kaleidl-ts#154).
 *
 * The protocol surface is `initialize`, `notifications/initialized`,
 * `ping`, `tools/list` and `tools/call`, over twelve read-only tools that
 * load a profile from its source text, lint it, label a content tree,
 * print its canonical LML, list the built-in sequences, explain one
 * element's label, lint a content tree on its own, report the
 * error-tolerant label report, and browse the convention and Metanorma
 * flavor profile catalogues.
 *
 * Protocol failures are JSON-RPC errors (parse error -32700, invalid
 * request -32600, method not found -32601, invalid params -32602);
 * a tool that fails at run time — a profile that does not load, a
 * document that does not label, an element with no label, an unknown
 * catalogue id — is a successful `tools/call` result carrying
 * `isError: true` and a text content item `CODE: message`.
 *
 * Edge-safe and CJS-safe: imports only the pure modules (`src/index.ts`,
 * `src/document.ts`) — no Node built-ins — and uses no `import.meta` and
 * no top-level await, so the Worker bundle can carry it.
 */
import {
  BUILTIN_SEQUENCE_SPECS,
  DEFAULT_SEQUENCES,
  Engine,
  convention,
  conventions,
  diagnosticFor,
  flavor,
  flavors,
  lint,
  lintDocument,
  loadProfile as loadYamlProfile,
  profileToLml,
  valueFor,
  type Profile,
} from "./index.js";
import { buildElement, documentRoot, isObject, walkIds } from "./document.js";

/** The MCP protocol revisions the server speaks, newest first. */
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** The revision answered when the client asks for one we do not speak. */
export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export const MCP_SERVER_NAME = "kaleidl";

/** JSON-RPC 2.0 / MCP error codes. */
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

/** The tool-error code when the named element is not in the document. */
export const UNKNOWN_ELEMENT_CODE = "KALEIDL_UNKNOWN_ELEMENT";

/** The tool-error code when the element exists but has no label. */
export const NO_LABEL_CODE = "KALEIDL_NO_LABEL";

/** The tool-error code when the named convention is not in the
 * convention profile library. */
export const UNKNOWN_CONVENTION_CODE = "KALEIDL_UNKNOWN_CONVENTION";

/** The tool-error code when the named flavor is not in the Metanorma
 * flavor profile corpus. */
export const UNKNOWN_FLAVOR_CODE = "KALEIDL_UNKNOWN_FLAVOR";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

const PROFILE_PROPERTIES = {
  profile: {
    type: "string",
    description:
      "The profile source text: an LML document (default) or its YAML realization.",
  },
  format: {
    type: "string",
    enum: ["lml", "yaml"],
    default: "lml",
    description: 'The profile text format: "lml" (default) or "yaml".',
  },
};

const DOCUMENT_PROPERTY = {
  type: ["object", "string"],
  description:
    "The content tree in the testsuite vectors' JSON shape — a { root: … } " +
    "object or the bare element carrying id, type, context, definition, " +
    "number, target and children — or that JSON as a string.",
};

const LABELS_PROPERTY = {
  type: "object",
  additionalProperties: { type: "string" },
  description:
    "Host label vocabulary: { key: Fluent pattern } entries merged over " +
    "the default English vocabulary for {token} placeholders.",
};

const READ_ONLY: McpToolAnnotations = { readOnlyHint: true };

/** The twelve tools `tools/list` advertises. */
export const MCP_TOOLS: McpTool[] = [
  {
    name: "validate_profile",
    description:
      "Load a profile from its source text and report whether it is valid, " +
      "how many instances it declares, and every error it raises. An invalid " +
      "profile is a successful result with valid: false.",
    inputSchema: {
      type: "object",
      properties: PROFILE_PROPERTIES,
      required: ["profile"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "lint_profile",
    description:
      "Lint a profile: instances no path from the style reaches, contexts " +
      "with no labeller, labellers without a template, duplicate labeller " +
      "ids, and sequences shadowing a built-in.",
    inputSchema: {
      type: "object",
      properties: PROFILE_PROPERTIES,
      required: ["profile"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "label_document",
    description:
      "Label a content tree with a profile and return the labels keyed by " +
      "element id (assignment and reference), the shape of " +
      "`kaleidl label --format json`.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_PROPERTIES,
        document: DOCUMENT_PROPERTY,
        labels: LABELS_PROPERTY,
      },
      required: ["profile", "document"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "format_lml",
    description: "Print the canonical LML realization of a profile.",
    inputSchema: {
      type: "object",
      properties: PROFILE_PROPERTIES,
      required: ["profile"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_sequences",
    description:
      "List the built-in MN 112 sequences: each sequence's name (the ref id " +
      "profiles use), its model type and a preview of its first values.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "explain_label",
    description:
      "Explain the label a profile gives one element: its manifest record — " +
      "assignment, reference, hierarchical path, sequence value, position, " +
      "labeller id and anchor.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_PROPERTIES,
        document: DOCUMENT_PROPERTY,
        element_id: {
          type: "string",
          minLength: 1,
          description: "The id of the element whose label to explain.",
        },
        labels: LABELS_PROPERTY,
      },
      required: ["profile", "document", "element_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "lint_document",
    description:
      "Lint a content tree without a profile: elements without an id, " +
      "duplicate element ids, self targets and dangling targets, in " +
      "depth-first pre-order — the shape of `kaleidl lint-document " +
      "--format json`.",
    inputSchema: {
      type: "object",
      properties: { document: DOCUMENT_PROPERTY },
      required: ["document"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "label_report",
    description:
      "Label a content tree error-tolerantly: a per-element rendering " +
      "failure is recorded in errors instead of aborting the run, and the " +
      "elements that rendered keep their labels and anchors — the " +
      "label-report.json shape { labels, anchors, errors }.",
    inputSchema: {
      type: "object",
      properties: {
        ...PROFILE_PROPERTIES,
        document: DOCUMENT_PROPERTY,
        labels: LABELS_PROPERTY,
      },
      required: ["profile", "document"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_conventions",
    description:
      "List the built-in convention profile library in catalogue order: " +
      "each profile's id, title and description.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "get_convention",
    description:
      "Get one built-in convention profile by id: its title, description " +
      "and both profile sources (lml and yaml). An unknown id is a tool " +
      "error KALEIDL_UNKNOWN_CONVENTION.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description: "The convention id (e.g. \"ietf-rfc\").",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_flavors",
    description:
      "List the Metanorma flavor profile corpus in catalogue order: each " +
      "profile's id, title and description.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "get_flavor",
    description:
      "Get one Metanorma flavor profile by id: its title, description " +
      "and both profile sources (lml and yaml). An unknown id is a tool " +
      "error KALEIDL_UNKNOWN_FLAVOR.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          minLength: 1,
          description: "The flavor id (e.g. \"iso\").",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
];

/** The MCP server's dependencies and negotiated surface. */
export interface McpServerOptions {
  /** The package version reported as `serverInfo.version`. */
  version: string;
  /** Loads an LML profile from its source text (the node loaders' grammar
   * on stdio, the hosted Worker's wasm core over HTTP). */
  loadLml(source: string): Promise<Profile>;
  /** The protocol revisions `initialize` negotiates, newest first; the
   * stdio server's default is [SUPPORTED_PROTOCOL_VERSIONS]. */
  protocolVersions?: readonly string[];
  /** The revision `initialize` answers when the client asks for one not
   * in `protocolVersions`; default [DEFAULT_PROTOCOL_VERSION]. */
  defaultProtocolVersion?: string;
  /** The `capabilities` object of the `initialize` result; default
   * `{ tools: {} }` (the hosted endpoint adds `listChanged: false`). */
  capabilities?: Record<string, unknown>;
}

/** One text content item of a tool result. */
export interface McpTextContent {
  type: "text";
  text: string;
}

/** The result of a `tools/call`: content items, and `isError` on a tool
 * execution failure. */
export interface McpToolResult {
  content: McpTextContent[];
  isError?: boolean;
}

/** A JSON-RPC error object. */
export interface JsonRpcError {
  code: number;
  message: string;
}

/** A JSON-RPC response. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

/** A protocol-level failure (JSON-RPC error code + message). */
class RpcError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

/** An argument that does not fit the tool's input schema (-32602). */
class InvalidParamsError extends Error {}

/** A tool execution failure carrying its stable error code. */
class ToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** A JSON-RPC error response. */
export function jsonRpcErrorResponse(
  id: string | number | null,
  code: number,
  message: string,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function errorCodeAndMessage(error: unknown): { code: string; message: string } {
  if (error instanceof ToolError) return { code: error.code, message: error.message };
  // The sealed LML grammar signals a parse failure by throwing a bare
  // message string; that is a parse error like the YAML loader's
  // ParseError.
  if (typeof error === "string") return { code: "KALEIDL_PARSE_ERROR", message: error };
  // The hosted Worker's runtime raises a typed error carrying its wire
  // code (KALEIDL_PARSE_ERROR, KALEIDL_RESOLUTION_ERROR, …) for a
  // failure the wasm core reported as a plain string.
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("KALEIDL_")) {
      return { code, message: error.message };
    }
  }
  const diagnostic = diagnosticFor(error);
  return { code: diagnostic.code, message: diagnostic.message };
}

const TOOL_NAMES = new Set(MCP_TOOLS.map((tool) => tool.name));

function requireString(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (typeof value !== "string") {
    throw new InvalidParamsError(`${JSON.stringify(name)} must be a string`);
  }
  return value;
}

/** The `id` argument of the catalogue lookup tools: a non-empty string. */
function requireCatalogueId(args: Record<string, unknown>): string {
  const id = requireString(args, "id");
  if (id === "") {
    throw new InvalidParamsError('"id" must be a non-empty string');
  }
  return id;
}

function profileFormat(args: Record<string, unknown>): "lml" | "yaml" {
  const format = args.format;
  if (format === undefined) return "lml";
  if (format !== "lml" && format !== "yaml") {
    throw new InvalidParamsError('"format" must be "lml" or "yaml"');
  }
  return format;
}

function labelsVocabulary(args: Record<string, unknown>): Record<string, string> {
  const labels = args.labels;
  if (labels === undefined) return {};
  if (!isObject(labels)) throw new InvalidParamsError('"labels" must be an object');
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value !== "string") {
      throw new InvalidParamsError(
        `"labels" value for ${JSON.stringify(key)} must be a string`,
      );
    }
    out[key] = value;
  }
  return out;
}

/** The document argument as parsed JSON: it may arrive as the object
 * itself or as a JSON string; a string that does not parse is a tool
 * failure, not an argument error. */
function documentValue(args: Record<string, unknown>): unknown {
  const raw = args.document;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError("KALEIDL_PARSE_ERROR", `document is not valid JSON: ${message}`);
    }
  }
  if (!isObject(raw)) {
    throw new InvalidParamsError('"document" must be an object or a JSON string');
  }
  return raw;
}

/** Rejects arguments the tool's input schema does not declare
 * (additionalProperties: false). */
function rejectUnknownArguments(args: Record<string, unknown>, tool: McpTool): void {
  const properties = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(args)) {
    if (!Object.prototype.hasOwnProperty.call(properties, key)) {
      throw new InvalidParamsError(`unknown argument ${JSON.stringify(key)}`);
    }
  }
}

async function loadProfile(
  options: McpServerOptions,
  args: Record<string, unknown>,
): Promise<Profile> {
  const source = requireString(args, "profile");
  const format = profileFormat(args);
  return format === "yaml" ? loadYamlProfile(source) : options.loadLml(source);
}

function sequencePreview(name: string): string[] {
  const sequence = DEFAULT_SEQUENCES[name];
  const preview: string[] = [];
  for (let position = 1; position <= 5; position += 1) {
    try {
      preview.push(valueFor(sequence, position));
    } catch {
      break;
    }
  }
  return preview;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  options: McpServerOptions,
): Promise<unknown> {
  switch (name) {
    case "validate_profile": {
      const source = requireString(args, "profile");
      const format = profileFormat(args);
      try {
        const profile =
          format === "yaml" ? loadYamlProfile(source) : await options.loadLml(source);
        return { valid: true, instances: Object.keys(profile.instances).length, errors: [] };
      } catch (error) {
        const { code, message } = errorCodeAndMessage(error);
        return { valid: false, errors: [{ code, message }] };
      }
    }
    case "lint_profile": {
      const profile = await loadProfile(options, args);
      const findings = lint(profile).map((finding) => ({
        code: finding.code,
        severity: finding.severity,
        instance: finding.instance,
        message: finding.message,
      }));
      return { findings };
    }
    case "label_document": {
      const profile = await loadProfile(options, args);
      const root = documentRoot(documentValue(args));
      const labels = labelsVocabulary(args);
      const result = new Engine(profile, labels).label(buildElement(root)).result;
      const out: Record<string, { assignment: string; reference: string }> = {};
      for (const [id, label] of Object.entries(result.labelsByElementId())) {
        out[id] = { assignment: label.value, reference: label.reference };
      }
      return out;
    }
    case "format_lml": {
      const profile = await loadProfile(options, args);
      return { lml: profileToLml(profile) };
    }
    case "list_sequences": {
      const sequences = Object.keys(BUILTIN_SEQUENCE_SPECS).map((name) => ({
        name,
        type: DEFAULT_SEQUENCES[name].type,
        preview: sequencePreview(name),
      }));
      return { sequences };
    }
    case "explain_label": {
      const profile = await loadProfile(options, args);
      const root = documentRoot(documentValue(args));
      const elementId = requireString(args, "element_id");
      if (elementId === "") {
        throw new InvalidParamsError('"element_id" must be a non-empty string');
      }
      const labels = labelsVocabulary(args);
      const result = new Engine(profile, labels).label(buildElement(root)).result;
      const record = result.manifest()[elementId];
      if (record !== undefined) return record;
      let present = false;
      walkIds(root, (id) => {
        if (id === elementId) present = true;
      });
      if (!present) {
        throw new ToolError(
          UNKNOWN_ELEMENT_CODE,
          `no element with id ${JSON.stringify(elementId)} in the document`,
        );
      }
      throw new ToolError(
        NO_LABEL_CODE,
        `element ${JSON.stringify(elementId)} has no label under this profile`,
      );
    }
    case "lint_document": {
      const element = buildElement(documentRoot(documentValue(args)));
      const findings = lintDocument(element).map((finding) => ({
        code: finding.code,
        severity: finding.severity,
        element: finding.element,
        message: finding.message,
      }));
      return { findings };
    }
    case "label_report": {
      const profile = await loadProfile(options, args);
      const root = documentRoot(documentValue(args));
      const labels = labelsVocabulary(args);
      const report = new Engine(profile, labels).labelReport(buildElement(root));
      const out: Record<string, { assignment: string; reference: string }> = {};
      for (const [id, label] of Object.entries(report.result.labelsByElementId())) {
        out[id] = { assignment: label.value, reference: label.reference };
      }
      return {
        labels: out,
        anchors: report.result.anchorsByElementId(),
        errors: report.errors.map((error) => ({
          element: error.element,
          code: error.code,
          message: error.message,
        })),
      };
    }
    case "list_conventions": {
      const entries = conventions().map(({ id, title, description }) => ({
        id,
        title,
        description,
      }));
      return { conventions: entries };
    }
    case "get_convention": {
      const id = requireCatalogueId(args);
      const entry = convention(id);
      if (entry === undefined) {
        throw new ToolError(
          UNKNOWN_CONVENTION_CODE,
          `no convention with id ${JSON.stringify(id)}`,
        );
      }
      return {
        id: entry.id,
        title: entry.title,
        description: entry.description,
        lml: entry.lml,
        yaml: entry.yaml,
      };
    }
    case "list_flavors": {
      const entries = flavors().map(({ id, title, description }) => ({
        id,
        title,
        description,
      }));
      return { flavors: entries };
    }
    case "get_flavor": {
      const id = requireCatalogueId(args);
      const entry = flavor(id);
      if (entry === undefined) {
        throw new ToolError(
          UNKNOWN_FLAVOR_CODE,
          `no flavor with id ${JSON.stringify(id)}`,
        );
      }
      return {
        id: entry.id,
        title: entry.title,
        description: entry.description,
        lml: entry.lml,
        yaml: entry.yaml,
      };
    }
    default:
      throw new RpcError(INVALID_PARAMS, `Invalid params: unknown tool ${JSON.stringify(name)}`);
  }
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  options: McpServerOptions,
): Promise<McpToolResult> {
  try {
    const payload = await callTool(name, args, options);
    return { content: [{ type: "text", text: JSON.stringify(payload) }] };
  } catch (error) {
    if (error instanceof InvalidParamsError) {
      throw new RpcError(INVALID_PARAMS, `Invalid params: ${error.message}`);
    }
    if (error instanceof RpcError) throw error;
    const { code, message } = errorCodeAndMessage(error);
    return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
  }
}

function initializeResult(
  params: unknown,
  options: McpServerOptions,
): Record<string, unknown> {
  if (params !== undefined && !isObject(params)) {
    throw new RpcError(INVALID_PARAMS, "Invalid params: initialize takes an object");
  }
  let requested: string | undefined;
  if (isObject(params) && params.protocolVersion !== undefined) {
    if (typeof params.protocolVersion !== "string") {
      throw new RpcError(
        INVALID_PARAMS,
        "Invalid params: protocolVersion must be a string",
      );
    }
    requested = params.protocolVersion;
  }
  const versions = options.protocolVersions ?? SUPPORTED_PROTOCOL_VERSIONS;
  const fallback = options.defaultProtocolVersion ?? DEFAULT_PROTOCOL_VERSION;
  const protocolVersion =
    requested !== undefined && versions.includes(requested) ? requested : fallback;
  return {
    protocolVersion,
    capabilities: options.capabilities ?? { tools: {} },
    serverInfo: { name: MCP_SERVER_NAME, version: options.version },
    instructions:
      "Validate, lint, label, explain, document-lint and error-tolerantly " +
      "report MN 112 (LADL) profiles and content trees, and browse the " +
      "built-in convention and Metanorma flavor profile catalogues. Profile " +
      "input is source text (LML by default, YAML with " +
      'format: "yaml"); a document is the testsuite JSON tree.',
  };
}

/** Handles one JSON-RPC message; returns the response, or null for a
 * notification (no response is ever sent to a notification). */
export async function handleMessage(
  message: unknown,
  options: McpServerOptions,
): Promise<JsonRpcResponse | null> {
  if (!isObject(message)) {
    return jsonRpcErrorResponse(
      null,
      INVALID_REQUEST,
      "Invalid Request: a JSON-RPC message is a single object",
    );
  }
  const idPresent = Object.prototype.hasOwnProperty.call(message, "id");
  const id = message.id;
  const validId = id === null || typeof id === "string" || typeof id === "number";
  if (
    message.jsonrpc !== "2.0" ||
    typeof message.method !== "string" ||
    (idPresent && !validId)
  ) {
    return jsonRpcErrorResponse(
      validId && idPresent ? (id as string | number | null) : null,
      INVALID_REQUEST,
      'Invalid Request: expected {"jsonrpc":"2.0","method":"…","id":…}',
    );
  }
  const method = message.method;
  // Notifications: no response, whatever happens.
  if (!idPresent || method.startsWith("notifications/")) return null;
  const responseId = id as string | number | null;
  const params = message.params;
  try {
    switch (method) {
      case "initialize":
        return { jsonrpc: "2.0", id: responseId, result: initializeResult(params, options) };
      case "ping":
        return { jsonrpc: "2.0", id: responseId, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id: responseId, result: { tools: MCP_TOOLS } };
      case "tools/call": {
        if (!isObject(params)) {
          throw new RpcError(
            INVALID_PARAMS,
            "Invalid params: tools/call requires { name, arguments }",
          );
        }
        if (typeof params.name !== "string") {
          throw new RpcError(INVALID_PARAMS, 'Invalid params: "name" must be a string');
        }
        const name = params.name;
        if (!TOOL_NAMES.has(name)) {
          throw new RpcError(INVALID_PARAMS, `Invalid params: unknown tool ${JSON.stringify(name)}`);
        }
        const tool = MCP_TOOLS.find((candidate) => candidate.name === name)!;
        const rawArguments = params.arguments;
        if (rawArguments !== undefined && !isObject(rawArguments)) {
          throw new RpcError(INVALID_PARAMS, 'Invalid params: "arguments" must be an object');
        }
        const args: Record<string, unknown> = rawArguments ?? {};
        try {
          rejectUnknownArguments(args, tool);
        } catch (error) {
          if (error instanceof InvalidParamsError) {
            throw new RpcError(INVALID_PARAMS, `Invalid params: ${error.message}`);
          }
          throw error;
        }
        const result = await runTool(name, args, options);
        return { jsonrpc: "2.0", id: responseId, result };
      }
      default:
        return jsonRpcErrorResponse(responseId, METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  } catch (error) {
    if (error instanceof RpcError) {
      return jsonRpcErrorResponse(responseId, error.code, error.message);
    }
    const message = error instanceof Error ? error.message : String(error);
    return jsonRpcErrorResponse(responseId, INTERNAL_ERROR, `Internal error: ${message}`);
  }
}
