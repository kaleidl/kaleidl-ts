/**
 * The MCP tool registry, resource catalogue, prompt library and JSON-RPC
 * 2.0 message handler shared by the stdio server (`src/mcp.ts`,
 * `kaleidl mcp`) and the hosted Streamable HTTP endpoint
 * (`worker/src/mcp.ts`, `POST /mcp`)
 * (kaleidl/kaleidl-ts#126, kaleidl/kaleidl-ts#145,
 * kaleidl/kaleidl-ts#154, kaleidl/kaleidl-ts#162,
 * kaleidl/kaleidl-ts#170).
 *
 * The server is **dual-era**: it speaks both the legacy initialize-based
 * revisions (`2025-11-25` and earlier) and the modern, stateless
 * `2026-07-28` revision (per-request `_meta`, `server/discover`,
 * `resultType: "complete"`, `ttlMs`/`cacheScope` caching hints). A
 * request carrying modern per-request `_meta` is served statelessly
 * with the current semantics; an `initialize` request (or any request
 * without modern `_meta`) keeps the legacy semantics and response shape.
 *
 * The tool surface is twelve read-only tools that load a profile from
 * its source text, lint it, label a content tree, print its canonical
 * LML, list the built-in sequences, explain one element's label, lint a
 * content tree on its own, report the error-tolerant label report, and
 * browse the convention and Metanorma flavor profile catalogues. Each
 * tool declares a `title` and a JSON Schema 2020-12 `outputSchema`; a
 * successful `tools/call` result carries the payload both as the text
 * content item (backwards compatible) and as `structuredContent`, which
 * conforms to the tool's `outputSchema`. A tool that fails at run time
 * keeps `isError: true` and its `CODE: message` text item and carries
 * no `structuredContent`.
 *
 * The server also exposes the static catalogues as MCP resources
 * (`kaleidl://sequences`, `kaleidl://conventions`, `kaleidl://flavors`
 * and the per-id `kaleidl://conventions/{id}` / `kaleidl://flavors/{id}`
 * templates), three worked prompts (`label-document`,
 * `validate-profile`, `choose-profile`) and MCP completions: the
 * `completions` capability (`{}`) plus `completion/complete`, which
 * suggests prefix-filtered values for the resource templates' `{id}`
 * variables (the seven convention ids, the 36 flavor ids) and for the
 * `choose-profile` prompt's `use_case` argument (the 43 built-in profile
 * ids); every other prompt argument is free text and completes to an
 * empty `values` list.
 *
 * The labeling tools (`label_document`, `explain_label`, `lint_document`
 * and `label_report`) also declare an **MCP Apps** view
 * (`_meta: { ui: { resourceUri: "ui://kaleidl/label-manifest.html" } }`,
 * MCP Apps extension 2026-01-26): the bundled self-contained HTML page
 * served at that `ui://` URI through `resources/list` (`mimeType:
 * "text/html;profile=mcp-app"` with `_meta.ui` default-deny CSP) and
 * `resources/read`. The page connects to the host through the official
 * `@modelcontextprotocol/ext-apps` `App` client and renders the pushed
 * tool result as a labels/manifest/findings table or an error state; a
 * host that does not support MCP Apps keeps the text and
 * `structuredContent` result unchanged. The server advertises the
 * extension in its capabilities (`capabilities.extensions`:
 * `{ "io.modelcontextprotocol/ui": {} }`) in both `initialize` and
 * `server/discover` (the 2026-07-28 extensions framework, SEP-1724 /
 * basic/versioning#extension-negotiation); the tool list stays static
 * and cacheable — a host without MCP Apps ignores `_meta.ui`.
 *
 * Protocol failures are JSON-RPC errors (parse error -32700, invalid
 * request -32600, method not found -32601, invalid params -32602 —
 * including an unknown resource, prompt, resource template or completion
 * argument; 2026-07-28 adds
 * `UnsupportedProtocolVersion` -32022, `HeaderMismatch` -32020 and
 * `MissingRequiredClientCapability` -32021); a tool that fails at run
 * time — a profile that does not load, a document that does not label,
 * an element with no label, an unknown catalogue id — is a successful
 * `tools/call` result carrying `isError: true` and a text content item
 * `CODE: message`.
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
import { MCP_APP_HTML } from "./mcp-app-html.js";

/** The modern, per-request-`_meta` protocol revisions the server speaks
 * (MCP `2026-07-28` and later), newest first. */
export const MODERN_PROTOCOL_VERSIONS = ["2026-07-28"];

/** The current modern MCP revision: stateless, per-request `_meta`,
 * `server/discover`, `resultType`. */
export const MODERN_PROTOCOL_VERSION = "2026-07-28";

/** The legacy, initialize-based protocol revisions the server negotiates,
 * newest first (`2025-11-25` is the newest legacy revision). */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

/** The legacy revision `initialize` answers when the client asks for one
 * we do not speak. */
export const DEFAULT_PROTOCOL_VERSION = "2025-06-18";

export const MCP_SERVER_NAME = "kaleidl";

/** Reserved per-request / per-response `_meta` keys (MCP 2026-07-28). */
export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
export const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";
export const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** The `_meta` key prefix reserved for MCP per-request/per-response
 * protocol fields: its presence marks a modern (2026-era) message. */
export const META_PREFIX = "io.modelcontextprotocol/";

/** `ttlMs` on the 2026-era `server/discover` result (the server's
 * supported versions, capabilities and identity are static). */
export const MCP_DISCOVER_TTL_MS = 3600000;

/** `ttlMs` on the 2026-era `tools/list` result (the twelve-tool registry
 * is static and returned in a deterministic order). */
export const MCP_TOOLS_LIST_TTL_MS = 300000;

/** `ttlMs` on the 2026-era `resources/list` and
 * `resources/templates/list` results (the resource catalogue and its
 * templates are static). */
export const MCP_RESOURCES_LIST_TTL_MS = 300000;

/** `ttlMs` on the 2026-era `resources/read` result (the catalogue
 * payloads are static). */
export const MCP_RESOURCES_READ_TTL_MS = 300000;

/** `ttlMs` on the 2026-era `prompts/list` result (the prompt library is
 * static). */
export const MCP_PROMPTS_LIST_TTL_MS = 300000;

/** The maximum number of values one `completion/complete` result
 * suggests (MCP's completion response cap: at most 100 suggestions per
 * response). `total` still reports the full match count and `hasMore` is
 * true when matches were cut off. */
export const MCP_COMPLETION_MAX_VALUES = 100;

/** `cacheScope` on the cacheable 2026-era results: the responses are the
 * same for every caller and carry no user data. */
export const MCP_CACHE_SCOPE = "public";

/** The MIME type of every JSON Kaleidl resource (`resources/list` and
 * `resources/read`). */
export const MCP_RESOURCE_MIME_TYPE = "application/json";

/** The MIME type of an MCP App UI resource (the MCP Apps extension,
 * 2026-01-26). */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

/** The MCP Apps extension identifier, advertised as a key of
 * `capabilities.extensions` (the MCP 2026-07-28 extensions framework,
 * SEP-1724 / basic/versioning#extension-negotiation). */
export const MCP_APP_EXTENSION = "io.modelcontextprotocol/ui";

/** The URI of the bundled MCP App view the labeling tools render their
 * results with. */
export const MCP_APP_RESOURCE_URI = "ui://kaleidl/label-manifest.html";

/** The `instructions` guidance string returned by `initialize` and
 * `server/discover`. */
export const MCP_INSTRUCTIONS =
  "Validate, lint, label, explain, document-lint and error-tolerantly " +
  "report MN 112 (LADL) profiles and content trees, and browse the " +
  "built-in convention and Metanorma flavor profile catalogues. Every " +
  "tool returns structuredContent matching its outputSchema; the " +
  "catalogues are also MCP resources (kaleidl://sequences, " +
  "kaleidl://conventions, kaleidl://flavors and the per-id templates), " +
  "the labeling tools declare an MCP Apps view " +
  "(ui://kaleidl/label-manifest.html), and three worked prompts " +
  "(label-document, validate-profile, choose-profile) are available. " +
  "Profile input is source text (LML by " +
  'default, YAML with format: "yaml"); a document is the testsuite ' +
  "JSON tree.";

/** JSON-RPC 2.0 / MCP error codes. */
export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

/** MCP 2026-07-28 protocol-defined error codes. */
export const HEADER_MISMATCH = -32020;
export const MISSING_REQUIRED_CLIENT_CAPABILITY = -32021;
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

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
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** The MCP Apps `_meta` a tool carries: the `ui://` resource URI the
 * host renders the tool's result with (MCP Apps extension). */
export interface McpToolUiMeta {
  ui: { resourceUri: string };
}

/** The MCP Apps `_meta.ui` a UI resource carries: its content security
 * policy and rendering preference. The Kaleidl view is fully
 * self-contained (inlined script and styles), so its CSP is
 * default-deny — no external connect, resource, frame or base-URI
 * origins. */
export interface McpAppUiMeta {
  ui: {
    csp: {
      connectDomains: string[];
      resourceDomains: string[];
      frameDomains: string[];
      baseUriDomains: string[];
    };
    prefersBorder: boolean;
  };
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  _meta?: McpToolUiMeta;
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

/** The JSON Schema dialect every tool `outputSchema` declares (MCP's
 * default dialect; 2026-07-28 `basic/index.md`, JSON Schema Usage). */
export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";

const ERROR_RECORD_SCHEMA = {
  type: "object",
  properties: {
    code: { type: "string", description: "The stable KALEIDL_* diagnostic code." },
    message: { type: "string", description: "The diagnostic message." },
  },
  required: ["code", "message"],
  additionalProperties: false,
};

const LABEL_SCHEMA = {
  type: "object",
  properties: {
    assignment: { type: "string", description: "The local label (assignment form)." },
    reference: { type: "string", description: "The global label (reference form)." },
  },
  required: ["assignment", "reference"],
  additionalProperties: false,
};

const LABELS_MAP_SCHEMA = {
  type: "object",
  description: "Labels keyed by element id, in document order.",
  additionalProperties: LABEL_SCHEMA,
};

const CATALOGUE_ENTRY_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    description: { type: "string" },
  },
  required: ["id", "title", "description"],
  additionalProperties: false,
};

const PROFILE_RECORD_SCHEMA = {
  type: "object",
  properties: {
    id: { type: "string" },
    title: { type: "string" },
    description: { type: "string" },
    lml: { type: "string", description: "The LML profile source." },
    yaml: { type: "string", description: "The YAML realization." },
  },
  required: ["id", "title", "description", "lml", "yaml"],
  additionalProperties: false,
};

const VALIDATE_PROFILE_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description:
    "Whether the profile loaded, how many instances it declares when it did, " +
    "and every error it raises.",
  properties: {
    valid: { type: "boolean", description: "True when the profile loaded." },
    instances: {
      type: "integer",
      minimum: 0,
      description: "The number of instances declared (present when valid is true).",
    },
    errors: {
      type: "array",
      description: "The diagnostics raised when the profile did not load.",
      items: ERROR_RECORD_SCHEMA,
    },
  },
  required: ["valid", "errors"],
  additionalProperties: false,
};

const LINT_PROFILE_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The profile lint findings, most severe first.",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: { type: "string", description: "The check's stable code." },
          severity: { type: "string", enum: ["error", "warning"] },
          instance: {
            type: ["string", "null"],
            description: "The instance the finding names.",
          },
          message: { type: "string" },
        },
        required: ["code", "severity", "instance", "message"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
};

const LABEL_DOCUMENT_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The labels keyed by element id, in document order.",
  additionalProperties: LABEL_SCHEMA,
};

const FORMAT_LML_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The canonical LML realization of the profile.",
  properties: {
    lml: { type: "string" },
  },
  required: ["lml"],
  additionalProperties: false,
};

const LIST_SEQUENCES_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The built-in MN 112 sequences in registry order.",
  properties: {
    sequences: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "The sequence name a profile's sequence reference uses.",
          },
          type: {
            type: "string",
            enum: ["NumericSequence", "CharacterSequence"],
            description: "The sequence model type.",
          },
          preview: {
            type: "array",
            items: { type: "string" },
            description: "A preview of the sequence's first values.",
          },
        },
        required: ["name", "type", "preview"],
        additionalProperties: false,
      },
    },
  },
  required: ["sequences"],
  additionalProperties: false,
};

const EXPLAIN_LABEL_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "One element's label manifest record.",
  properties: {
    assignment: { type: "string", description: "The local label (assignment form)." },
    reference: { type: "string", description: "The global label (reference form)." },
    hierarchical: {
      type: ["string", "null"],
      description: "The ancestor-chain hierarchical path.",
    },
    sequence_value: {
      type: ["string", "null"],
      description: "The resolved sequence value at the element's position.",
    },
    position: {
      type: ["integer", "null"],
      description: "The 1-based position in the element's context.",
    },
    labeller_id: {
      type: ["string", "null"],
      description: "The model id of the labeller that produced the label.",
    },
    anchor: {
      type: ["string", "null"],
      description: "The element's anchor, or null when it has none.",
    },
  },
  required: [
    "assignment",
    "reference",
    "hierarchical",
    "sequence_value",
    "position",
    "labeller_id",
    "anchor",
  ],
  additionalProperties: false,
};

const LINT_DOCUMENT_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The profile-free document lint findings in depth-first pre-order.",
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        properties: {
          code: { type: "string", description: "The check's stable code." },
          severity: { type: "string", enum: ["error", "warning"] },
          element: {
            type: ["string", "null"],
            description: "The element id the finding is about, or null.",
          },
          message: { type: "string" },
        },
        required: ["code", "severity", "element", "message"],
        additionalProperties: false,
      },
    },
  },
  required: ["findings"],
  additionalProperties: false,
};

const LABEL_REPORT_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description:
    "The error-tolerant label report: the labels and anchors of every " +
    "element that rendered and the per-element rendering failures.",
  properties: {
    labels: LABELS_MAP_SCHEMA,
    anchors: {
      type: "object",
      description:
        "Anchors keyed by element id, in document order (elements without an anchor are omitted).",
      additionalProperties: { type: "string" },
    },
    errors: {
      type: "array",
      description: "Per-element rendering failures, in document/plan order.",
      items: {
        type: "object",
        properties: {
          element: {
            type: ["string", "null"],
            description: "The element id, or null for an element without one.",
          },
          code: { type: "string", description: "The stable KALEIDL_* error code." },
          message: { type: "string" },
        },
        required: ["element", "code", "message"],
        additionalProperties: false,
      },
    },
  },
  required: ["labels", "anchors", "errors"],
  additionalProperties: false,
};

const LIST_CONVENTIONS_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The built-in convention profile catalogue in catalogue order.",
  properties: {
    conventions: { type: "array", items: CATALOGUE_ENTRY_SCHEMA },
  },
  required: ["conventions"],
  additionalProperties: false,
};

const GET_CONVENTION_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description:
    "One convention profile: its title, description and both profile sources.",
  properties: PROFILE_RECORD_SCHEMA.properties,
  required: PROFILE_RECORD_SCHEMA.required,
  additionalProperties: false,
};

const LIST_FLAVORS_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description: "The Metanorma flavor profile corpus in catalogue order.",
  properties: {
    flavors: { type: "array", items: CATALOGUE_ENTRY_SCHEMA },
  },
  required: ["flavors"],
  additionalProperties: false,
};

const GET_FLAVOR_OUTPUT_SCHEMA = {
  $schema: JSON_SCHEMA_DIALECT,
  type: "object",
  description:
    "One Metanorma flavor profile: its title, description and both profile sources.",
  properties: PROFILE_RECORD_SCHEMA.properties,
  required: PROFILE_RECORD_SCHEMA.required,
  additionalProperties: false,
};

/** Every tool is read-only, idempotent and closed-world (it never reads
 * the filesystem or the network; inputs are source text). */
const READ_ONLY: McpToolAnnotations = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

/** The `_meta` that binds a labeling tool's result to the bundled MCP
 * App view (`MCP_APP_RESOURCE_URI`). */
const LABEL_VIEW_META: McpToolUiMeta = {
  ui: { resourceUri: MCP_APP_RESOURCE_URI },
};

/** The twelve tools `tools/list` advertises. The four labeling tools
 * (`label_document`, `explain_label`, `lint_document`, `label_report`)
 * carry `_meta.ui.resourceUri` pointing at the bundled MCP App view
 * (`MCP_APP_RESOURCE_URI`). */
export const MCP_TOOLS: McpTool[] = [
  {
    name: "validate_profile",
    title: "Validate profile",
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
    outputSchema: VALIDATE_PROFILE_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "lint_profile",
    title: "Lint profile",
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
    outputSchema: LINT_PROFILE_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "label_document",
    title: "Label document",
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
    outputSchema: LABEL_DOCUMENT_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
    _meta: LABEL_VIEW_META,
  },
  {
    name: "format_lml",
    title: "Format LML",
    description: "Print the canonical LML realization of a profile.",
    inputSchema: {
      type: "object",
      properties: PROFILE_PROPERTIES,
      required: ["profile"],
      additionalProperties: false,
    },
    outputSchema: FORMAT_LML_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "list_sequences",
    title: "List built-in sequences",
    description:
      "List the built-in MN 112 sequences: each sequence's name (the ref id " +
      "profiles use), its model type and a preview of its first values.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    outputSchema: LIST_SEQUENCES_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "explain_label",
    title: "Explain label",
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
    outputSchema: EXPLAIN_LABEL_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
    _meta: LABEL_VIEW_META,
  },
  {
    name: "lint_document",
    title: "Lint document",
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
    outputSchema: LINT_DOCUMENT_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
    _meta: LABEL_VIEW_META,
  },
  {
    name: "label_report",
    title: "Label report",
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
    outputSchema: LABEL_REPORT_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
    _meta: LABEL_VIEW_META,
  },
  {
    name: "list_conventions",
    title: "List convention profiles",
    description:
      "List the built-in convention profile library in catalogue order: " +
      "each profile's id, title and description.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    outputSchema: LIST_CONVENTIONS_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "get_convention",
    title: "Get convention profile",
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
    outputSchema: GET_CONVENTION_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "list_flavors",
    title: "List Metanorma flavor profiles",
    description:
      "List the Metanorma flavor profile corpus in catalogue order: each " +
      "profile's id, title and description.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    outputSchema: LIST_FLAVORS_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
  {
    name: "get_flavor",
    title: "Get Metanorma flavor profile",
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
    outputSchema: GET_FLAVOR_OUTPUT_SCHEMA,
    annotations: READ_ONLY,
  },
];

/** One MCP resource definition (`resources/list`). */
export interface McpResource {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
  _meta?: McpAppUiMeta;
}

/** One MCP resource template definition (`resources/templates/list`). */
export interface McpResourceTemplate {
  uriTemplate: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
}

/** One text content item of a `resources/read` result. */
export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
  _meta?: McpAppUiMeta;
}

/** The URI of the built-in sequences resource. */
export const MCP_RESOURCE_SEQUENCES_URI = "kaleidl://sequences";

/** The URI of the convention profile catalogue resource. */
export const MCP_RESOURCE_CONVENTIONS_URI = "kaleidl://conventions";

/** The URI of the Metanorma flavor profile catalogue resource. */
export const MCP_RESOURCE_FLAVORS_URI = "kaleidl://flavors";

/** The URI template of a single convention profile resource. */
export const MCP_RESOURCE_CONVENTION_TEMPLATE = "kaleidl://conventions/{id}";

/** The URI template of a single Metanorma flavor profile resource. */
export const MCP_RESOURCE_FLAVOR_TEMPLATE = "kaleidl://flavors/{id}";

const CONVENTION_URI_PREFIX = "kaleidl://conventions/";
const FLAVOR_URI_PREFIX = "kaleidl://flavors/";

/** The MCP Apps `_meta.ui` the view resource declares in
 * `resources/list` and on its `resources/read` content item: the page
 * inlines its script and styles, so the CSP is default-deny — no
 * external connect, resource, frame or base-URI origins. */
export const MCP_APP_UI_META: McpAppUiMeta = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
    prefersBorder: true,
  },
};

/** The static catalogue resources `resources/list` advertises: the
 * built-in sequences, the convention profile catalogue, the Metanorma
 * flavor profile catalogue and the bundled MCP App view the labeling
 * tools render their results with. The per-id profile resources are
 * advertised as templates (`MCP_RESOURCE_TEMPLATES`) and read through
 * `resources/read`. */
export const MCP_RESOURCES: McpResource[] = [
  {
    uri: MCP_RESOURCE_SEQUENCES_URI,
    name: "sequences",
    title: "Built-in sequences",
    description:
      "The built-in MN 112 sequences: each sequence's name, model type " +
      "and a preview of its first values (the list_sequences payload).",
    mimeType: MCP_RESOURCE_MIME_TYPE,
  },
  {
    uri: MCP_RESOURCE_CONVENTIONS_URI,
    name: "conventions",
    title: "Convention profiles",
    description:
      "The built-in convention profile catalogue in catalogue order: each " +
      "profile's id, title and description (the list_conventions payload).",
    mimeType: MCP_RESOURCE_MIME_TYPE,
  },
  {
    uri: MCP_RESOURCE_FLAVORS_URI,
    name: "flavors",
    title: "Metanorma flavor profiles",
    description:
      "The Metanorma flavor profile catalogue in catalogue order: each " +
      "profile's id, title and description (the list_flavors payload).",
    mimeType: MCP_RESOURCE_MIME_TYPE,
  },
  {
    uri: MCP_APP_RESOURCE_URI,
    name: "label-manifest",
    title: "Label manifest view",
    description:
      "The bundled MCP App view the labeling tools render their results " +
      "with: labels, manifest records, reports and lint findings as a " +
      "readable table or an error state (self-contained HTML, default-deny CSP).",
    mimeType: MCP_APP_MIME_TYPE,
    _meta: MCP_APP_UI_META,
  },
];

/** The parameterized resource templates `resources/templates/list`
 * advertises for the per-id convention and flavor profile sources. */
export const MCP_RESOURCE_TEMPLATES: McpResourceTemplate[] = [
  {
    uriTemplate: MCP_RESOURCE_CONVENTION_TEMPLATE,
    name: "convention-profile",
    title: "Convention profile",
    description:
      "One built-in convention profile by id: its title, description and " +
      "both profile sources (lml and yaml) — the get_convention payload.",
    mimeType: MCP_RESOURCE_MIME_TYPE,
  },
  {
    uriTemplate: MCP_RESOURCE_FLAVOR_TEMPLATE,
    name: "flavor-profile",
    title: "Metanorma flavor profile",
    description:
      "One Metanorma flavor profile by id: its title, description and " +
      "both profile sources (lml and yaml) — the get_flavor payload.",
    mimeType: MCP_RESOURCE_MIME_TYPE,
  },
];

/** One argument of an MCP prompt (`prompts/list`). */
export interface McpPromptArgument {
  name: string;
  description: string;
  required: boolean;
}

/** One MCP prompt definition (`prompts/list`). */
export interface McpPrompt {
  name: string;
  title: string;
  description: string;
  arguments: McpPromptArgument[];
}

/** One message of a `prompts/get` result. */
export interface McpPromptMessage {
  role: "user";
  content: McpTextContent;
}

/** The result of a `prompts/get`. */
export interface McpPromptGetResult {
  description: string;
  messages: McpPromptMessage[];
}

/** The three worked prompts `prompts/list` advertises. */
export const MCP_PROMPTS: McpPrompt[] = [
  {
    name: "label-document",
    title: "Label a document",
    description:
      "Label a content tree with an MN 112 (LADL) profile and return the " +
      "labels keyed by element id.",
    arguments: [
      {
        name: "profile",
        description:
          "The profile source text (LML by default, or YAML with format: yaml).",
        required: true,
      },
      {
        name: "document",
        description: "The content tree in the testsuite JSON shape, as JSON text.",
        required: true,
      },
    ],
  },
  {
    name: "validate-profile",
    title: "Validate a profile",
    description:
      "Load an MN 112 (LADL) profile and report whether it is valid, how " +
      "many instances it declares and every error it raises.",
    arguments: [
      {
        name: "profile",
        description:
          "The profile source text (LML by default, or YAML with format: yaml).",
        required: true,
      },
    ],
  },
  {
    name: "choose-profile",
    title: "Choose a profile",
    description:
      "Pick the closest built-in convention or Metanorma flavor profile " +
      "for a described use case.",
    arguments: [
      {
        name: "use_case",
        description:
          "A description of the document type, numbering convention or Metanorma flavor needed.",
        required: true,
      },
    ],
  },
];

/** One `completion/complete` suggestion set: the suggested values (at
 * most MCP_COMPLETION_MAX_VALUES), the total number of matches and
 * whether more matches exist than were returned. */
export interface McpCompletion {
  values: string[];
  total: number;
  hasMore: boolean;
}

/** The result payload of a `completion/complete` request: the
 * `completion` object both protocol eras carry. */
export interface McpCompleteResult {
  completion: McpCompletion;
}

/** The completion suggestions of each resource template's `{id}`
 * variable, keyed by the template's URI: the catalogue ids in catalogue
 * order (the seven convention ids and the 36 flavor ids). */
export const MCP_RESOURCE_TEMPLATE_COMPLETIONS: Readonly<
  Record<string, readonly string[]>
> = Object.freeze({
  [MCP_RESOURCE_CONVENTION_TEMPLATE]: Object.freeze(conventions().map((entry) => entry.id)),
  [MCP_RESOURCE_FLAVOR_TEMPLATE]: Object.freeze(flavors().map((entry) => entry.id)),
});

/** The prompt arguments with an enumerable suggestion set, keyed by
 * prompt name then argument name: `choose-profile`'s `use_case`
 * suggests the built-in profile ids (the seven convention ids then the
 * 36 flavor ids, in catalogue order). Every other prompt argument
 * (`label-document`'s `profile` and `document`, `validate-profile`'s
 * `profile`) is free text: `completion/complete` answers it with an
 * empty `values` list. */
export const MCP_PROMPT_ARGUMENT_COMPLETIONS: Readonly<
  Record<string, Readonly<Record<string, readonly string[]>>>
> = Object.freeze({
  "choose-profile": Object.freeze({
    use_case: Object.freeze([
      ...MCP_RESOURCE_TEMPLATE_COMPLETIONS[MCP_RESOURCE_CONVENTION_TEMPLATE],
      ...MCP_RESOURCE_TEMPLATE_COMPLETIONS[MCP_RESOURCE_FLAVOR_TEMPLATE],
    ]),
  }),
});

/** The default `capabilities` object of `initialize` and
 * `server/discover`: the twelve read-only tools, the static resources,
 * the prompts, the completions capability (none of which change during
 * a session), and the MCP Apps extension (`io.modelcontextprotocol/ui`)
 * the server implements. */
export function defaultCapabilities(): Record<string, unknown> {
  return {
    tools: {},
    resources: { listChanged: false },
    prompts: { listChanged: false },
    completions: {},
    extensions: { [MCP_APP_EXTENSION]: {} },
  };
}

/** The MCP server's dependencies and negotiated surface. */
export interface McpServerOptions {
  /** The package version reported as `serverInfo.version`. */
  version: string;
  /** Loads an LML profile from its source text (the node loaders' grammar
   * on stdio, the hosted Worker's wasm core over HTTP). */
  loadLml(source: string): Promise<Profile>;
  /** The legacy protocol revisions `initialize` negotiates, newest first;
   * the stdio server's default is [SUPPORTED_PROTOCOL_VERSIONS]. */
  protocolVersions?: readonly string[];
  /** The modern (per-request `_meta`) protocol revisions the server speaks,
   * newest first; default [MODERN_PROTOCOL_VERSIONS]. They are advertised
   * by `server/discover` and accepted in `_meta` on every request. */
  modernProtocolVersions?: readonly string[];
  /** The legacy revision `initialize` answers when the client asks for one
   * not in `protocolVersions`; default [DEFAULT_PROTOCOL_VERSION]. */
  defaultProtocolVersion?: string;
  /** The `capabilities` object of the `initialize` and `server/discover`
   * results; default `defaultCapabilities()` (`{ tools: {},
   * resources: { listChanged: false }, prompts: { listChanged: false },
   * completions: {}, extensions: { "io.modelcontextprotocol/ui": {} }
   * }`); the hosted endpoint also sets `tools.listChanged: false`. */
  capabilities?: Record<string, unknown>;
}

/** One text content item of a tool result. */
export interface McpTextContent {
  type: "text";
  text: string;
}

/** The result of a `tools/call`: content items, the structured payload
 * matching the tool's `outputSchema` on a successful call, and `isError`
 * on a tool execution failure (which carries no `structuredContent`). */
export interface McpToolResult {
  content: McpTextContent[];
  structuredContent?: unknown;
  isError?: boolean;
}

/** A JSON-RPC error object. */
export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

/** A JSON-RPC response. */
export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: JsonRpcError;
}

/** A protocol-level failure (JSON-RPC error code + message, and optional
 * structured `data` such as the `supported` version list). */
class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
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
  data?: unknown,
): JsonRpcResponse {
  const error: JsonRpcError = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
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

/** The `list_sequences` payload (also the `kaleidl://sequences`
 * resource). */
function sequencesPayload(): {
  sequences: Array<{ name: string; type: string; preview: string[] }>;
} {
  const sequences = Object.keys(BUILTIN_SEQUENCE_SPECS).map((name) => ({
    name,
    type: DEFAULT_SEQUENCES[name].type,
    preview: sequencePreview(name),
  }));
  return { sequences };
}

/** The catalogue listing entries (id, title, description) in catalogue
 * order — the `list_conventions` / `list_flavors` payloads and the
 * `kaleidl://conventions` / `kaleidl://flavors` resources. */
function catalogueEntries(
  entries: readonly { id: string; title: string; description: string }[],
): Array<{ id: string; title: string; description: string }> {
  return entries.map(({ id, title, description }) => ({ id, title, description }));
}

/** The `list_conventions` payload (also the `kaleidl://conventions`
 * resource). */
function conventionsPayload(): {
  conventions: Array<{ id: string; title: string; description: string }>;
} {
  return { conventions: catalogueEntries(conventions()) };
}

/** The `list_flavors` payload (also the `kaleidl://flavors` resource). */
function flavorsPayload(): {
  flavors: Array<{ id: string; title: string; description: string }>;
} {
  return { flavors: catalogueEntries(flavors()) };
}

/** One profile record with both sources — the `get_convention` /
 * `get_flavor` payload and the per-id resources. */
function profileRecordPayload(entry: {
  id: string;
  title: string;
  description: string;
  lml: string;
  yaml: string;
}): { id: string; title: string; description: string; lml: string; yaml: string } {
  return {
    id: entry.id,
    title: entry.title,
    description: entry.description,
    lml: entry.lml,
    yaml: entry.yaml,
  };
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
    case "list_sequences":
      return sequencesPayload();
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
    case "list_conventions":
      return conventionsPayload();
    case "get_convention": {
      const id = requireCatalogueId(args);
      const entry = convention(id);
      if (entry === undefined) {
        throw new ToolError(
          UNKNOWN_CONVENTION_CODE,
          `no convention with id ${JSON.stringify(id)}`,
        );
      }
      return profileRecordPayload(entry);
    }
    case "list_flavors":
      return flavorsPayload();
    case "get_flavor": {
      const id = requireCatalogueId(args);
      const entry = flavor(id);
      if (entry === undefined) {
        throw new ToolError(
          UNKNOWN_FLAVOR_CODE,
          `no flavor with id ${JSON.stringify(id)}`,
        );
      }
      return profileRecordPayload(entry);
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
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: payload,
    };
  } catch (error) {
    if (error instanceof InvalidParamsError) {
      throw new RpcError(INVALID_PARAMS, `Invalid params: ${error.message}`);
    }
    if (error instanceof RpcError) throw error;
    const { code, message } = errorCodeAndMessage(error);
    // A tool execution error keeps the text `CODE: message` item and
    // carries no structuredContent: it does not conform to outputSchema.
    return { content: [{ type: "text", text: `${code}: ${message}` }], isError: true };
  }
}

/** True when a request's `_meta` carries any reserved
 * `io.modelcontextprotocol/*` key — the marker of a modern (2026-era)
 * per-request-metadata message. */
export function hasModernMetadata(meta: unknown): boolean {
  if (!isObject(meta)) return false;
  return Object.keys(meta).some((key) => key.startsWith(META_PREFIX));
}

/** The modern revisions the server accepts in per-request `_meta`. */
function modernVersions(options: McpServerOptions): readonly string[] {
  return options.modernProtocolVersions ?? MODERN_PROTOCOL_VERSIONS;
}

/** The legacy revisions the server negotiates through `initialize`. */
function legacyVersions(options: McpServerOptions): readonly string[] {
  return options.protocolVersions ?? SUPPORTED_PROTOCOL_VERSIONS;
}

/** Every protocol revision the server speaks, modern first and without
 * duplicates — the `supportedVersions` list of `server/discover` and the
 * `data.supported` list of `UnsupportedProtocolVersionError`. */
export function supportedProtocolVersions(options: {
  protocolVersions?: readonly string[];
  modernProtocolVersions?: readonly string[];
}): string[] {
  const out: string[] = [];
  for (const version of [
    ...(options.modernProtocolVersions ?? MODERN_PROTOCOL_VERSIONS),
    ...(options.protocolVersions ?? SUPPORTED_PROTOCOL_VERSIONS),
  ]) {
    if (!out.includes(version)) out.push(version);
  }
  return out;
}

function serverInfo(options: McpServerOptions): { name: string; version: string } {
  return { name: MCP_SERVER_NAME, version: options.version };
}

/** The per-response `_meta` every 2026-era result carries. */
function serverInfoMeta(options: McpServerOptions): Record<string, unknown> {
  return { [META_SERVER_INFO]: serverInfo(options) };
}

/** A 2026-era result envelope: `resultType: "complete"`, the payload
 * fields, and `_meta["io.modelcontextprotocol/serverInfo"]`. */
function modernResult(
  options: McpServerOptions,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return { resultType: "complete", ...fields, _meta: serverInfoMeta(options) };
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
  const versions = legacyVersions(options);
  const fallback = options.defaultProtocolVersion ?? DEFAULT_PROTOCOL_VERSION;
  const protocolVersion =
    requested !== undefined && versions.includes(requested) ? requested : fallback;
  return {
    protocolVersion,
    capabilities: options.capabilities ?? defaultCapabilities(),
    serverInfo: serverInfo(options),
    instructions: MCP_INSTRUCTIONS,
  };
}

/** The `_meta` of a 2026-era request after validating its required
 * fields (`io.modelcontextprotocol/protocolVersion` and
 * `io.modelcontextprotocol/clientCapabilities`): a request missing a
 * required field is malformed (-32602), and an unsupported version is an
 * `UnsupportedProtocolVersionError` (-32022) listing the versions the
 * server speaks. */
function modernRequestMeta(
  params: unknown,
  options: McpServerOptions,
): Record<string, unknown> {
  if (params !== undefined && !isObject(params)) {
    throw new RpcError(INVALID_PARAMS, "Invalid params: request params must be an object");
  }
  const meta = isObject(params) ? params._meta : undefined;
  if (!isObject(meta)) {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: missing required _meta field ${JSON.stringify(META_PROTOCOL_VERSION)}`,
    );
  }
  const requested = meta[META_PROTOCOL_VERSION];
  if (typeof requested !== "string") {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: _meta field ${JSON.stringify(META_PROTOCOL_VERSION)} must be a string`,
    );
  }
  if (!modernVersions(options).includes(requested)) {
    throw new RpcError(UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
      supported: supportedProtocolVersions(options),
      requested,
    });
  }
  if (!Object.prototype.hasOwnProperty.call(meta, META_CLIENT_CAPABILITIES)) {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: missing required _meta field ${JSON.stringify(META_CLIENT_CAPABILITIES)}`,
    );
  }
  if (!isObject(meta[META_CLIENT_CAPABILITIES])) {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: _meta field ${JSON.stringify(META_CLIENT_CAPABILITIES)} must be an object`,
    );
  }
  if (meta[META_CLIENT_INFO] !== undefined && !isObject(meta[META_CLIENT_INFO])) {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: _meta field ${JSON.stringify(META_CLIENT_INFO)} must be an object`,
    );
  }
  return meta;
}

/** Validates a `tools/call` request (shared by both eras) and runs the
 * tool: returns the tool result or throws a JSON-RPC error. */
async function toolsCallResult(
  params: unknown,
  options: McpServerOptions,
): Promise<McpToolResult> {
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
  return runTool(name, args, options);
}

/** The JSON-RPC error for a `resources/read` URI the server does not
 * serve: MCP 2026-07-28 specifies `-32602` (Invalid params) with the
 * requested URI in `data`. */
function resourceNotFound(uri: string): RpcError {
  return new RpcError(INVALID_PARAMS, "Resource not found", { uri });
}

/** Reads one resource URI: the MCP App view HTML, the three static
 * catalogue resources and the per-id convention/flavor profile sources.
 * Returns the view as a `text/html;profile=mcp-app` content item (with
 * its `_meta.ui` CSP) and each catalogue/profile as an
 * `application/json` text content item; an unknown URI (including an
 * unknown profile id) is `Resource not found` (-32602). */
function readResourceContent(uri: string): McpResourceContent {
  if (uri === MCP_APP_RESOURCE_URI) {
    return {
      uri,
      mimeType: MCP_APP_MIME_TYPE,
      text: MCP_APP_HTML,
      _meta: MCP_APP_UI_META,
    };
  }
  let payload: unknown;
  if (uri === MCP_RESOURCE_SEQUENCES_URI) {
    payload = sequencesPayload();
  } else if (uri === MCP_RESOURCE_CONVENTIONS_URI) {
    payload = conventionsPayload();
  } else if (uri === MCP_RESOURCE_FLAVORS_URI) {
    payload = flavorsPayload();
  } else if (uri.startsWith(CONVENTION_URI_PREFIX)) {
    const id = uri.slice(CONVENTION_URI_PREFIX.length);
    const entry = convention(id);
    if (entry === undefined) throw resourceNotFound(uri);
    payload = profileRecordPayload(entry);
  } else if (uri.startsWith(FLAVOR_URI_PREFIX)) {
    const id = uri.slice(FLAVOR_URI_PREFIX.length);
    const entry = flavor(id);
    if (entry === undefined) throw resourceNotFound(uri);
    payload = profileRecordPayload(entry);
  } else {
    throw resourceNotFound(uri);
  }
  return {
    uri,
    mimeType: MCP_RESOURCE_MIME_TYPE,
    text: JSON.stringify(payload),
  };
}

/** Validates a `resources/read` request (shared by both eras) and reads
 * the resource: returns `{ contents }` or throws a JSON-RPC error. */
function resourcesReadResult(params: unknown): { contents: McpResourceContent[] } {
  if (!isObject(params)) {
    throw new RpcError(INVALID_PARAMS, "Invalid params: resources/read requires { uri }");
  }
  const uri = params.uri;
  if (typeof uri !== "string") {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "uri" must be a string');
  }
  return { contents: [readResourceContent(uri)] };
}

/** Renders the message text of one prompt from its validated arguments. */
function renderPrompt(name: string, args: Record<string, string>): string {
  switch (name) {
    case "label-document":
      return (
        "Label this content tree with the given MN 112 (LADL) profile.\n\n" +
        "Call the `label_document` MCP tool with the `profile` and `document` " +
        "arguments below (or write them to files and run `kaleidl label --format " +
        "json`), then report the labels keyed by element id. Use `explain_label` " +
        "to explain one element's label, or `label_report` for error-tolerant " +
        "labeling.\n\n" +
        `profile:\n${args.profile}\n\n` +
        `document:\n${args.document}`
      );
    case "validate-profile":
      return (
        "Validate this MN 112 (LADL) profile.\n\n" +
        "Call the `validate_profile` MCP tool with the `profile` argument below " +
        "and report whether the profile is valid, how many instances it declares " +
        "and every error it raises. Follow with `lint_profile` for house-style " +
        "findings and `format_lml` for its canonical LML realization.\n\n" +
        `profile:\n${args.profile}`
      );
    case "choose-profile":
      return (
        "Choose the closest built-in profile for this use case:\n\n" +
        `${args.use_case}\n\n` +
        "Browse the seven convention profiles and the 36 Metanorma flavor " +
        "profiles with the `list_conventions` and `list_flavors` MCP tools (or " +
        "read the `kaleidl://conventions` and `kaleidl://flavors` resources). " +
        "Then fetch the chosen profile's LML and YAML sources with " +
        "`get_convention` or `get_flavor` and confirm it loads with " +
        "`validate_profile`."
      );
    default:
      throw new RpcError(
        INVALID_PARAMS,
        `Invalid params: unknown prompt ${JSON.stringify(name)}`,
      );
  }
}

/** Validates a `prompts/get` request (shared by both eras) and renders
 * the prompt: returns `{ description, messages }` or throws a JSON-RPC
 * error (unknown prompt, unknown argument, non-string argument, or a
 * missing required argument — all `-32602`). */
function promptsGetResult(params: unknown): McpPromptGetResult {
  if (!isObject(params)) {
    throw new RpcError(
      INVALID_PARAMS,
      "Invalid params: prompts/get requires { name, arguments }",
    );
  }
  if (typeof params.name !== "string") {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "name" must be a string');
  }
  const name = params.name;
  const prompt = MCP_PROMPTS.find((candidate) => candidate.name === name);
  if (prompt === undefined) {
    throw new RpcError(
      INVALID_PARAMS,
      `Invalid params: unknown prompt ${JSON.stringify(name)}`,
    );
  }
  const rawArguments = params.arguments;
  if (rawArguments !== undefined && !isObject(rawArguments)) {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "arguments" must be an object');
  }
  const args: Record<string, unknown> = rawArguments ?? {};
  const declared = new Map(prompt.arguments.map((argument) => [argument.name, argument]));
  for (const [key, value] of Object.entries(args)) {
    if (!declared.has(key)) {
      throw new RpcError(
        INVALID_PARAMS,
        `Invalid params: unknown argument ${JSON.stringify(key)}`,
      );
    }
    if (typeof value !== "string") {
      throw new RpcError(
        INVALID_PARAMS,
        `Invalid params: argument ${JSON.stringify(key)} must be a string`,
      );
    }
  }
  for (const argument of prompt.arguments) {
    if (argument.required && !Object.prototype.hasOwnProperty.call(args, argument.name)) {
      throw new RpcError(
        INVALID_PARAMS,
        `Invalid params: missing required argument ${JSON.stringify(argument.name)}`,
      );
    }
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(args)) values[key] = value as string;
  return {
    description: prompt.description,
    messages: [
      {
        role: "user",
        content: { type: "text", text: renderPrompt(prompt.name, values) },
      },
    ],
  };
}

/** Prefix-filters one completion suggestion set: case-insensitive prefix
 * match in candidate order, the first MCP_COMPLETION_MAX_VALUES matches,
 * the total match count and whether matches were cut off. An empty
 * prefix matches every candidate. */
function prefixMatches(candidates: readonly string[], prefix: string): McpCompletion {
  const needle = prefix.toLowerCase();
  const matches = candidates.filter((value) => value.toLowerCase().startsWith(needle));
  const values = matches.slice(0, MCP_COMPLETION_MAX_VALUES);
  return { values, total: matches.length, hasMore: values.length < matches.length };
}

/** The suggestion set one `completion/complete` reference completes
 * from: a prompt argument's enumerable values (an empty list for a
 * free-text argument) or a resource template's `{id}` variable (the
 * catalogue ids). An unknown prompt name, an unknown resource template,
 * an unknown argument name and an unknown ref type are invalid params
 * (-32602), as the spec's error rules require. */
function completionCandidates(
  ref: Record<string, unknown>,
  argumentName: string,
): readonly string[] {
  const type = ref.type;
  if (typeof type !== "string") {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "ref.type" must be a string');
  }
  switch (type) {
    case "ref/prompt": {
      const name = ref.name;
      if (typeof name !== "string") {
        throw new RpcError(INVALID_PARAMS, 'Invalid params: "ref.name" must be a string');
      }
      const prompt = MCP_PROMPTS.find((candidate) => candidate.name === name);
      if (prompt === undefined) {
        throw new RpcError(
          INVALID_PARAMS,
          `Invalid params: unknown prompt ${JSON.stringify(name)}`,
        );
      }
      if (!prompt.arguments.some((argument) => argument.name === argumentName)) {
        throw new RpcError(
          INVALID_PARAMS,
          `Invalid params: unknown argument ${JSON.stringify(argumentName)}`,
        );
      }
      return MCP_PROMPT_ARGUMENT_COMPLETIONS[name]?.[argumentName] ?? [];
    }
    case "ref/resource": {
      const uri = ref.uri;
      if (typeof uri !== "string") {
        throw new RpcError(INVALID_PARAMS, 'Invalid params: "ref.uri" must be a string');
      }
      if (!Object.prototype.hasOwnProperty.call(MCP_RESOURCE_TEMPLATE_COMPLETIONS, uri)) {
        throw new RpcError(
          INVALID_PARAMS,
          `Invalid params: unknown resource template ${JSON.stringify(uri)}`,
        );
      }
      // Each resource template has the single {id} variable.
      if (argumentName !== "id") {
        throw new RpcError(
          INVALID_PARAMS,
          `Invalid params: unknown argument ${JSON.stringify(argumentName)}`,
        );
      }
      return MCP_RESOURCE_TEMPLATE_COMPLETIONS[uri];
    }
    default:
      throw new RpcError(
        INVALID_PARAMS,
        `Invalid params: unknown ref type ${JSON.stringify(type)}`,
      );
  }
}

/** Validates a `completion/complete` request (shared by both eras) and
 * computes the prefix-filtered suggestions for its reference's argument:
 * returns `{ completion }` or throws a JSON-RPC error (a malformed
 * request, a missing or non-string reference/argument field, an unknown
 * prompt, an unknown resource template, an unknown argument name or an
 * unknown ref type — all -32602). */
function completeResult(params: unknown): McpCompleteResult {
  if (!isObject(params)) {
    throw new RpcError(
      INVALID_PARAMS,
      "Invalid params: completion/complete requires { ref, argument }",
    );
  }
  const ref = params.ref;
  if (!isObject(ref)) {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "ref" must be an object');
  }
  const argument = params.argument;
  if (!isObject(argument)) {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "argument" must be an object');
  }
  if (typeof argument.name !== "string") {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "argument.name" must be a string');
  }
  if (typeof argument.value !== "string") {
    throw new RpcError(INVALID_PARAMS, 'Invalid params: "argument.value" must be a string');
  }
  if (params.context !== undefined) {
    if (!isObject(params.context)) {
      throw new RpcError(INVALID_PARAMS, 'Invalid params: "context" must be an object');
    }
    const contextArguments = params.context.arguments;
    if (contextArguments !== undefined) {
      if (!isObject(contextArguments)) {
        throw new RpcError(
          INVALID_PARAMS,
          'Invalid params: "context.arguments" must be an object',
        );
      }
      for (const [key, value] of Object.entries(contextArguments)) {
        if (typeof value !== "string") {
          throw new RpcError(
            INVALID_PARAMS,
            `Invalid params: "context.arguments" value for ${JSON.stringify(key)} must be a string`,
          );
        }
      }
    }
  }
  const candidates = completionCandidates(ref, argument.name);
  return { completion: prefixMatches(candidates, argument.value) };
}

/** Serves one request under the 2026-07-28 per-request-metadata model:
 * validates `_meta`, dispatches `server/discover`, `ping`, `tools/list`,
 * `tools/call`, `resources/list`, `resources/read`,
 * `resources/templates/list`, `prompts/list`, `prompts/get` and
 * `completion/complete`, and shapes every result as `{ resultType:
 * "complete", …, _meta: { serverInfo } }` (the cacheable list/read
 * results also carry `ttlMs` and `cacheScope`; `completion/complete` has
 * no caching hints — the spec does not mark completion results
 * cacheable). */
async function handleModernRequest(
  responseId: string | number | null,
  method: string,
  params: unknown,
  options: McpServerOptions,
): Promise<JsonRpcResponse> {
  modernRequestMeta(params, options);
  switch (method) {
    case "server/discover":
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          supportedVersions: supportedProtocolVersions(options),
          capabilities: options.capabilities ?? defaultCapabilities(),
          instructions: MCP_INSTRUCTIONS,
          ttlMs: MCP_DISCOVER_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    case "ping":
      return { jsonrpc: "2.0", id: responseId, result: modernResult(options) };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          tools: MCP_TOOLS,
          ttlMs: MCP_TOOLS_LIST_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    case "tools/call": {
      const toolResult = await toolsCallResult(params, options);
      const fields: Record<string, unknown> = { content: toolResult.content };
      if (toolResult.structuredContent !== undefined) {
        fields.structuredContent = toolResult.structuredContent;
      }
      if (toolResult.isError !== undefined) fields.isError = toolResult.isError;
      return { jsonrpc: "2.0", id: responseId, result: modernResult(options, fields) };
    }
    case "resources/list":
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          resources: MCP_RESOURCES,
          ttlMs: MCP_RESOURCES_LIST_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    case "resources/templates/list":
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          resourceTemplates: MCP_RESOURCE_TEMPLATES,
          ttlMs: MCP_RESOURCES_LIST_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    case "resources/read": {
      const resourceResult = resourcesReadResult(params);
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          contents: resourceResult.contents,
          ttlMs: MCP_RESOURCES_READ_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    }
    case "prompts/list":
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          prompts: MCP_PROMPTS,
          ttlMs: MCP_PROMPTS_LIST_TTL_MS,
          cacheScope: MCP_CACHE_SCOPE,
        }),
      };
    case "prompts/get": {
      const promptResult = promptsGetResult(params);
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, {
          description: promptResult.description,
          messages: promptResult.messages,
        }),
      };
    }
    case "completion/complete": {
      // MCP 2026-07-28 does not mark completion results cacheable: no
      // ttlMs / cacheScope.
      const completion = completeResult(params);
      return {
        jsonrpc: "2.0",
        id: responseId,
        result: modernResult(options, { completion: completion.completion }),
      };
    }
    default:
      return jsonRpcErrorResponse(responseId, METHOD_NOT_FOUND, `Method not found: ${method}`);
  }
}

/** How `handleMessage` decides the protocol era of a message. */
export interface HandleMessageContext {
  /** Serve the message under the 2026-era per-request `_meta` semantics
   * even when `_meta` is absent or unrecognized. The HTTP transport sets
   * this when the `MCP-Protocol-Version` header names a modern revision:
   * a header-only modern request missing `_meta` is a malformed modern
   * request (-32602), not a legacy one. */
  modern?: boolean;
}

/** Handles one JSON-RPC message; returns the response, or null for a
 * notification (no response is ever sent to a notification). */
export async function handleMessage(
  message: unknown,
  options: McpServerOptions,
  context: HandleMessageContext = {},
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
  const meta = isObject(params) ? params._meta : undefined;
  const modern = context.modern === true || hasModernMetadata(meta);
  try {
    if (modern) {
      return await handleModernRequest(responseId, method, params, options);
    }
    switch (method) {
      case "initialize":
        return { jsonrpc: "2.0", id: responseId, result: initializeResult(params, options) };
      case "ping":
        return { jsonrpc: "2.0", id: responseId, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id: responseId, result: { tools: MCP_TOOLS } };
      case "tools/call":
        return {
          jsonrpc: "2.0",
          id: responseId,
          result: await toolsCallResult(params, options),
        };
      case "resources/list":
        return {
          jsonrpc: "2.0",
          id: responseId,
          result: { resources: MCP_RESOURCES },
        };
      case "resources/templates/list":
        return {
          jsonrpc: "2.0",
          id: responseId,
          result: { resourceTemplates: MCP_RESOURCE_TEMPLATES },
        };
      case "resources/read":
        return { jsonrpc: "2.0", id: responseId, result: resourcesReadResult(params) };
      case "prompts/list":
        return { jsonrpc: "2.0", id: responseId, result: { prompts: MCP_PROMPTS } };
      case "prompts/get":
        return { jsonrpc: "2.0", id: responseId, result: promptsGetResult(params) };
      case "completion/complete":
        return { jsonrpc: "2.0", id: responseId, result: completeResult(params) };
      default:
        return jsonRpcErrorResponse(responseId, METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  } catch (error) {
    if (error instanceof RpcError) {
      return jsonRpcErrorResponse(responseId, error.code, error.message, error.data);
    }
    const detail = error instanceof Error ? error.message : String(error);
    return jsonRpcErrorResponse(responseId, INTERNAL_ERROR, `Internal error: ${detail}`);
  }
}
