/**
 * The MCP server (kaleidl/kaleidl-ts#126, kaleidl/kaleidl-ts#145,
 * kaleidl/kaleidl-ts#162, kaleidl/kaleidl-ts#170): `kaleidl mcp` speaks
 * newline-delimited JSON-RPC 2.0 on stdio. These tests spawn the CLI
 * subcommand through child_process, write JSON-RPC lines and assert the
 * responses — initialize, notifications, ping, tools/list (all twelve
 * tools, schemas, output schemas, annotations and the MCP Apps
 * `_meta.ui.resourceUri` on the four labeling tools), tools/call
 * success and error paths for each tool (structuredContent validated
 * against the tool's outputSchema), the resources and prompts
 * (list/read/templates/get, including the bundled MCP App view HTML),
 * completions (completion/complete for resource-template ids and prompt
 * arguments), plus the protocol errors (unknown method, invalid
 * request, invalid params, parse error).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { conventions, flavors, loadProfile, profileToLml } from "../src/index.js";
import {
  JSON_SCHEMA_DIALECT,
  MCP_APP_EXTENSION,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_APP_UI_META,
  MCP_CACHE_SCOPE,
  MCP_DISCOVER_TTL_MS,
  MCP_PROMPTS,
  MCP_PROMPTS_LIST_TTL_MS,
  MCP_RESOURCE_MIME_TYPE,
  MCP_RESOURCES,
  MCP_RESOURCES_LIST_TTL_MS,
  MCP_RESOURCES_READ_TTL_MS,
  MCP_RESOURCE_TEMPLATES,
  MCP_TOOLS,
  MCP_TOOLS_LIST_TTL_MS,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  MODERN_PROTOCOL_VERSION,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "../src/mcp-tools.js";
import { MCP_APP_HTML } from "../src/mcp-app-html.js";
import { validateJsonSchema, validateJsonSchemaDefinition } from "./support/json-schema.js";

const ROOT = path.resolve(import.meta.dirname ?? ".", "..");
const CLI = path.join(ROOT, "src", "cli.ts");
const VECTORS = path.join(ROOT, "vectors");
const PROFILE_LML = path.join(VECTORS, "profiles", "iso_iec_label_style.lml");
const PROFILE_YAML = path.join(VECTORS, "profiles", "iso_iec_label_style.yaml");
const GOLDEN_TREE = path.join(VECTORS, "documents", "golden-tree.json");
const GOLDEN_LABELS = path.join(VECTORS, "expected", "golden-tree-labels.json");
const GOLDEN_MANIFEST = path.join(VECTORS, "expected", "golden-tree-manifest.json");
const VOCAB_LML = path.join(VECTORS, "profiles", "vocab-label-style.lml");
const VOCAB_YAML = path.join(VECTORS, "profiles", "vocab-label-style.yaml");
const VOCAB_TREE = path.join(VECTORS, "documents", "vocab-tree.json");
const VOCAB_FRENCH = path.join(VECTORS, "documents", "labels-fr.json");
const VOCAB_FRENCH_LABELS = path.join(VECTORS, "expected", "vocab-tree-labels-fr.json");
const DOCUMENT_LINT_TREE = path.join(VECTORS, "documents", "document-lint-tree.json");
const DOCUMENT_LINT_FINDINGS = path.join(VECTORS, "expected", "document-lint.json");
const ANCHORS_LML = path.join(VECTORS, "profiles", "anchors_label_style.lml");
const ANCHORS_YAML = path.join(VECTORS, "profiles", "anchors_label_style.yaml");
const LABEL_REPORT_TREE = path.join(VECTORS, "documents", "label-report-tree.json");
const LABEL_REPORT_EXPECTED = path.join(VECTORS, "expected", "label-report.json");
const CONVENTIONS_FILE = path.join(ROOT, "data", "conventions.json");
const FLAVORS_FILE = path.join(ROOT, "data", "flavors.json");

function readText(file: string): string {
  return fs.readFileSync(file, "utf-8");
}

function readJson(file: string): any {
  return JSON.parse(readText(file));
}

/** A live `kaleidl mcp` child process driven over newline-delimited
 * JSON-RPC 2.0, like an MCP client. */
interface McpClient {
  /** Writes one request/notification line and returns nothing. */
  send(message: unknown): void;
  /** Writes raw text to stdin (for malformed lines and split chunks). */
  writeRaw(text: string): void;
  /** The next JSON-RPC response line, parsed. */
  next(): Promise<any>;
  /** Sends a request and awaits its response. */
  call(message: unknown): Promise<any>;
  /** Ends stdin and resolves the process exit status. */
  close(): Promise<number | null>;
  /** Everything the server wrote to stderr so far. */
  stderrText(): string;
  /** Response lines still unread (0 after a fully drained test). */
  unread(): number;
}

function startMcp(t: { after(fn: () => unknown): void }): McpClient {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--import", "tsx", CLI, "mcp"],
    { cwd: ROOT, stdio: ["pipe", "pipe", "pipe"] },
  );
  let buffer = "";
  let stderr = "";
  const lines: string[] = [];
  const waiters: ((line: string) => void)[] = [];
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    for (;;) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const waiter = waiters.shift();
      if (waiter) waiter(line);
      else lines.push(line);
    }
  });
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve(code));
  });

  const nextLine = (): Promise<string> => {
    const queued = lines.shift();
    if (queued !== undefined) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("timed out waiting for an MCP response")),
        15000,
      );
      waiters.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });
  };
  const next = async (): Promise<any> => {
    const line = await nextLine();
    try {
      return JSON.parse(line);
    } catch {
      throw new Error(`stdout carried a non-JSON line: ${JSON.stringify(line)}`);
    }
  };
  const client: McpClient = {
    send(message: unknown): void {
      client.writeRaw(`${JSON.stringify(message)}\n`);
    },
    writeRaw(text: string): void {
      child.stdin.write(text);
    },
    next,
    async call(message: unknown): Promise<any> {
      client.send(message);
      return next();
    },
    async close(): Promise<number | null> {
      child.stdin.end();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          exit,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("MCP server did not exit after stdin closed")),
              15000,
            );
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    stderrText(): string {
      return stderr;
    },
    unread(): number {
      return lines.length;
    },
  };
  t.after(async () => {
    if (child.exitCode === null) {
      child.stdin.end();
      child.kill();
    }
  });
  return client;
}

const request = (id: number | string, method: string, params?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method,
  ...(params === undefined ? {} : { params }),
});

const toolCall = (id: number | string, name: string, args?: unknown) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, ...(args === undefined ? {} : { arguments: args }) },
});

/** The capability set stdio advertises in `initialize` and
 * `server/discover`. */
const STDIO_CAPABILITIES = {
  tools: {},
  resources: { listChanged: false },
  prompts: { listChanged: false },
  completions: {},
  extensions: { "io.modelcontextprotocol/ui": {} },
};

/** The annotations of every Kaleidl tool: read-only, idempotent and
 * closed-world. */
const TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

const toolByName = (name: string) => {
  const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
  assert.ok(tool, `MCP_TOOLS advertises ${name}`);
  return tool!;
};

/** The JSON payload of a successful (non-error) tool result; the
 * `structuredContent` must equal the parsed text item. */
function payload(response: any): any {
  assert.equal(response.result.isError, undefined, JSON.stringify(response));
  assert.equal(response.result.content.length, 1);
  assert.equal(response.result.content[0].type, "text");
  const parsed = JSON.parse(response.result.content[0].text);
  assert.deepEqual(response.result.structuredContent, parsed);
  return parsed;
}

/** Asserts the response's `structuredContent` validates against the
 * named tool's `outputSchema` and returns it. */
function assertStructured(response: any, toolName: string): any {
  const tool = toolByName(toolName);
  const parsed = payload(response);
  assert.equal(typeof tool.outputSchema, "object");
  assert.equal((tool.outputSchema as Record<string, unknown>).type, "object");
  assert.deepEqual(
    validateJsonSchema(tool.outputSchema, response.result.structuredContent),
    [],
    `${toolName} structuredContent conforms to its outputSchema`,
  );
  return parsed;
}

/** The text of an `isError: true` tool result (which carries no
 * `structuredContent`). */
function toolErrorText(response: any): string {
  assert.equal(response.result.isError, true, JSON.stringify(response));
  assert.equal(
    Object.prototype.hasOwnProperty.call(response.result, "structuredContent"),
    false,
    "a tool error carries no structuredContent",
  );
  assert.equal(response.result.content.length, 1);
  assert.equal(response.result.content[0].type, "text");
  return response.result.content[0].text;
}

const SMELLY_YAML = `schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Lint style"
    contexts: [ref: DocContext]
    labellers: ["id:clause_labeller"]
- name: DocContext
  type: LabelContext
  properties: { name: doc }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: clause_labeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: DocContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [ref: ClauseTemplate]
- name: dead_labeller
  type: Labeller
  properties:
    id: dead
    context: {ref: DocContext}
    type: figure
`;

test("initialize, ping and notifications over stdio", async (t) => {
  const client = startMcp(t);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };

  const init = await client.call(
    request(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    }),
  );
  assert.equal(init.jsonrpc, "2.0");
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.deepEqual(init.result.capabilities, STDIO_CAPABILITIES);
  // The MCP Apps extension is advertised in capabilities.extensions
  // (the 2026-07-28 extensions framework) in the legacy era too.
  assert.equal(MCP_APP_EXTENSION, "io.modelcontextprotocol/ui");
  assert.deepEqual(init.result.capabilities.extensions, {
    "io.modelcontextprotocol/ui": {},
  });
  assert.deepEqual(init.result.capabilities.extensions[MCP_APP_EXTENSION], {});
  assert.deepEqual(init.result.serverInfo, { name: "kaleidl", version: pkg.version });

  // A supported older revision is echoed; an unknown one falls back.
  const older = await client.call(
    request(2, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: {} }),
  );
  assert.equal(older.result.protocolVersion, "2024-11-05");
  const unknownVersion = await client.call(
    request(3, "initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: {} }),
  );
  assert.equal(unknownVersion.result.protocolVersion, "2025-06-18");

  // notifications/initialized produces no response: the next line is the
  // ping's answer.
  client.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const ping = await client.call(request(4, "ping"));
  assert.deepEqual(ping, { jsonrpc: "2.0", id: 4, result: {} });

  // Any notification is unanswered, and stdout carries protocol messages only.
  client.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } });
  const ping2 = await client.call(request(5, "ping"));
  assert.deepEqual(ping2, { jsonrpc: "2.0", id: 5, result: {} });

  // A message split across two writes is reassembled.
  const split = JSON.stringify(request(6, "ping"));
  client.writeRaw(split.slice(0, 10));
  await new Promise((resolve) => setTimeout(resolve, 20));
  client.writeRaw(`${split.slice(10)}\n`);
  assert.deepEqual(await client.next(), { jsonrpc: "2.0", id: 6, result: {} });

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("tools/list advertises the twelve tools with schemas and annotations", async (t) => {
  const client = startMcp(t);
  const response = await client.call(request(1, "tools/list"));
  const tools = response.result.tools as any[];
  assert.equal(tools.length, 12);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      "validate_profile",
      "lint_profile",
      "label_document",
      "format_lml",
      "list_sequences",
      "explain_label",
      "lint_document",
      "label_report",
      "list_conventions",
      "get_convention",
      "list_flavors",
      "get_flavor",
    ],
  );
  for (const tool of tools) {
    assert.equal(typeof tool.description, "string");
    assert.ok(tool.description.length > 0, `${tool.name} has a description`);
    assert.equal(typeof tool.title, "string");
    assert.ok(tool.title.length > 0, `${tool.name} has a title`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.outputSchema.$schema, JSON_SCHEMA_DIALECT);
    assert.equal(tool.outputSchema.type, "object");
    assert.deepEqual(tool.annotations, TOOL_ANNOTATIONS);
    // The schema is well-formed for the keyword subset the tests validate
    // and rejects a value that is not of the tool's output shape.
    assert.deepEqual(validateJsonSchemaDefinition(tool.outputSchema), []);
    assert.ok(
      validateJsonSchema(tool.outputSchema, { unexpected: true }).length > 0,
      `${tool.name} outputSchema rejects a non-conforming value`,
    );
  }
  assert.equal(
    new Set(tools.map((tool) => tool.title)).size,
    tools.length,
    "every tool has a distinct title",
  );
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));

  assert.deepEqual(byName.validate_profile.inputSchema.required, ["profile"]);
  assert.equal(byName.validate_profile.inputSchema.properties.profile.type, "string");
  assert.deepEqual(byName.validate_profile.inputSchema.properties.format.enum, ["lml", "yaml"]);
  assert.equal(byName.validate_profile.inputSchema.properties.format.default, "lml");

  assert.deepEqual(byName.lint_profile.inputSchema.required, ["profile"]);
  assert.deepEqual(byName.format_lml.inputSchema.required, ["profile"]);

  assert.deepEqual(byName.label_document.inputSchema.required, ["profile", "document"]);
  assert.deepEqual(byName.label_document.inputSchema.properties.document.type, [
    "object",
    "string",
  ]);
  assert.equal(byName.label_document.inputSchema.properties.labels.type, "object");
  assert.deepEqual(byName.label_document.inputSchema.properties.labels.additionalProperties, {
    type: "string",
  });

  assert.deepEqual(byName.explain_label.inputSchema.required, [
    "profile",
    "document",
    "element_id",
  ]);
  assert.equal(byName.explain_label.inputSchema.properties.element_id.type, "string");

  assert.deepEqual(byName.list_sequences.inputSchema.properties, {});

  assert.deepEqual(byName.lint_document.inputSchema.required, ["document"]);
  assert.deepEqual(byName.lint_document.inputSchema.properties.document.type, [
    "object",
    "string",
  ]);
  assert.deepEqual(Object.keys(byName.lint_document.inputSchema.properties), ["document"]);

  assert.deepEqual(byName.label_report.inputSchema.required, ["profile", "document"]);
  assert.deepEqual(
    Object.keys(byName.label_report.inputSchema.properties).sort(),
    ["document", "format", "labels", "profile"],
  );
  assert.deepEqual(byName.label_report.inputSchema.properties.format.enum, ["lml", "yaml"]);

  assert.deepEqual(byName.list_conventions.inputSchema.properties, {});
  assert.deepEqual(byName.list_flavors.inputSchema.properties, {});
  for (const name of ["get_convention", "get_flavor"]) {
    assert.deepEqual(byName[name].inputSchema.required, ["id"]);
    assert.equal(byName[name].inputSchema.properties.id.type, "string");
    assert.equal(byName[name].inputSchema.properties.id.minLength, 1);
  }

  assert.equal(await client.close(), 0);
});

test("validate_profile reports valid profiles and invalid profiles as results", async (t) => {
  const client = startMcp(t);
  const lml = readText(PROFILE_LML);
  const yaml = readText(PROFILE_YAML);
  const expectedInstances = Object.keys(loadProfile(yaml).instances).length;

  const fromLml = await client.call(
    toolCall(1, "validate_profile", { profile: lml }),
  );
  assert.deepEqual(payload(fromLml), {
    valid: true,
    instances: expectedInstances,
    errors: [],
  });

  const fromYaml = await client.call(
    toolCall(2, "validate_profile", { profile: yaml, format: "yaml" }),
  );
  assert.deepEqual(payload(fromYaml), {
    valid: true,
    instances: expectedInstances,
    errors: [],
  });

  // An unparsable LML profile is a successful result with valid: false,
  // never a tool error.
  const badLml = await client.call(toolCall(3, "validate_profile", { profile: "nonsense {{" }));
  assert.equal(badLml.result.isError, undefined);
  const badLmlPayload = payload(badLml);
  assert.equal(badLmlPayload.valid, false);
  assert.equal(badLmlPayload.instances, undefined);
  assert.equal(badLmlPayload.errors.length, 1);
  assert.equal(badLmlPayload.errors[0].code, "KALEIDL_PARSE_ERROR");
  assert.match(badLmlPayload.errors[0].message, /Parse failed/);

  // A YAML realization with the wrong schema is a parse error; an
  // unresolved reference is a resolution error.
  const badSchema = await client.call(
    toolCall(4, "validate_profile", { profile: "schema: nope\ninstances: []\n", format: "yaml" }),
  );
  assert.deepEqual(payload(badSchema), {
    valid: false,
    errors: [{ code: "KALEIDL_PARSE_ERROR", message: 'unsupported schema "nope"; expected "mn112/1"' }],
  });
  const unresolved = await client.call(
    toolCall(5, "validate_profile", {
      profile:
        "schema: mn112/1\ninstances:\n- name: Style\n  type: LabelStyle\n  properties:\n" +
        "    contexts: [{ref: Missing}]\n",
      format: "yaml",
    }),
  );
  const unresolvedPayload = payload(unresolved);
  assert.equal(unresolvedPayload.valid, false);
  assert.equal(unresolvedPayload.errors[0].code, "KALEIDL_RESOLUTION_ERROR");
  assert.match(unresolvedPayload.errors[0].message, /undefined instance "Missing"/);

  // Invalid arguments are JSON-RPC invalid params errors.
  const missing = await client.call(toolCall(6, "validate_profile", {}));
  assert.equal(missing.error.code, -32602);
  const nonString = await client.call(toolCall(7, "validate_profile", { profile: 42 }));
  assert.equal(nonString.error.code, -32602);
  const badFormat = await client.call(
    toolCall(8, "validate_profile", { profile: lml, format: "json" }),
  );
  assert.equal(badFormat.error.code, -32602);

  assert.equal(await client.close(), 0);
});

test("lint_profile returns findings and a bad profile is a tool error", async (t) => {
  const client = startMcp(t);
  const clean = await client.call(
    toolCall(1, "lint_profile", { profile: readText(PROFILE_LML) }),
  );
  assert.deepEqual(payload(clean), { findings: [] });

  const smelly = await client.call(
    toolCall(2, "lint_profile", { profile: SMELLY_YAML, format: "yaml" }),
  );
  const findings = payload(smelly).findings as any[];
  for (const finding of findings) {
    assert.deepEqual(Object.keys(finding).sort(), ["code", "instance", "message", "severity"]);
  }
  assert.deepEqual(findings[0], {
    code: "labeller_without_template",
    severity: "error",
    instance: "dead_labeller",
    message:
      'labeller "dead_labeller" has no label template — labeling an element it labels fails',
  });
  assert.ok(
    findings.some(
      (finding) => finding.code === "unreachable_instance" && finding.instance === "dead_labeller",
    ),
  );

  const failed = await client.call(toolCall(3, "lint_profile", { profile: "nonsense {{" }));
  assert.match(toolErrorText(failed), /^KALEIDL_PARSE_ERROR: Parse failed/);

  assert.equal(await client.close(), 0);
});

test("label_document returns the CLI label json and resolves host labels", async (t) => {
  const client = startMcp(t);
  const lml = readText(PROFILE_LML);
  const yaml = readText(PROFILE_YAML);
  const tree = readText(GOLDEN_TREE);

  const fromLmlString = await client.call(
    toolCall(1, "label_document", { profile: lml, document: tree }),
  );
  assert.deepEqual(payload(fromLmlString), readJson(GOLDEN_LABELS));

  const fromYamlObject = await client.call(
    toolCall(2, "label_document", { profile: yaml, format: "yaml", document: JSON.parse(tree) }),
  );
  assert.deepEqual(payload(fromYamlObject), readJson(GOLDEN_LABELS));

  // The optional host vocabulary resolves {token} placeholders.
  const french = await client.call(
    toolCall(3, "label_document", {
      profile: readText(VOCAB_LML),
      document: JSON.parse(readText(VOCAB_TREE)),
      labels: readJson(VOCAB_FRENCH),
    }),
  );
  assert.deepEqual(payload(french), readJson(VOCAB_FRENCH_LABELS));

  // A bad profile or an unparsable document is a tool error.
  const badProfile = await client.call(
    toolCall(4, "label_document", { profile: "nonsense {{", document: tree }),
  );
  assert.match(toolErrorText(badProfile), /^KALEIDL_PARSE_ERROR: Parse failed/);
  const badDocument = await client.call(
    toolCall(5, "label_document", { profile: lml, document: "{not json" }),
  );
  assert.match(toolErrorText(badDocument), /^KALEIDL_PARSE_ERROR: document is not valid JSON/);
  const notAnObject = await client.call(
    toolCall(6, "label_document", { profile: lml, document: "[]" }),
  );
  assert.match(toolErrorText(notAnObject), /^KALEIDL_PARSE_ERROR: a document is a JSON object/);

  // A labeling error (an element with no template) is a tool error too.
  const noTemplate = await client.call(
    toolCall(7, "label_document", {
      profile: SMELLY_YAML,
      format: "yaml",
      document: { type: "document", id: "d", context: "DocContext", children: [{ type: "figure", id: "f" }] },
    }),
  );
  assert.match(toolErrorText(noTemplate), /^KALEIDL_RESOLUTION_ERROR: labeller "dead_labeller" has no label template/);

  const missing = await client.call(toolCall(8, "label_document", { profile: lml }));
  assert.equal(missing.error.code, -32602);
  assert.equal(await client.close(), 0);
});

test("format_lml returns the canonical LML realization", async (t) => {
  const client = startMcp(t);
  const yaml = readText(PROFILE_YAML);
  const lml = readText(PROFILE_LML);
  const expected = profileToLml(loadProfile(yaml));

  const fromYaml = await client.call(
    toolCall(1, "format_lml", { profile: yaml, format: "yaml" }),
  );
  assert.deepEqual(payload(fromYaml), { lml: expected });

  const fromLml = await client.call(toolCall(2, "format_lml", { profile: lml }));
  assert.deepEqual(payload(fromLml), { lml: expected });

  const bad = await client.call(toolCall(3, "format_lml", { profile: "nonsense {{" }));
  assert.match(toolErrorText(bad), /^KALEIDL_PARSE_ERROR: Parse failed/);
  assert.equal(await client.close(), 0);
});

test("list_sequences lists the built-in sequences with value previews", async (t) => {
  const client = startMcp(t);
  const response = await client.call(toolCall(1, "list_sequences", {}));
  const sequences = payload(response).sequences as any[];
  assert.equal(sequences.length, 34);
  for (const sequence of sequences) {
    assert.deepEqual(Object.keys(sequence), ["name", "type", "preview"]);
    assert.ok(["NumericSequence", "CharacterSequence"].includes(sequence.type));
    assert.equal(sequence.preview.length, 5, `${sequence.name} previews five values`);
    for (const value of sequence.preview) assert.equal(typeof value, "string");
  }
  const byName = Object.fromEntries(sequences.map((sequence) => [sequence.name, sequence]));
  assert.deepEqual(byName.DecimalNumericSequence, {
    name: "DecimalNumericSequence",
    type: "NumericSequence",
    preview: ["1", "2", "3", "4", "5"],
  });
  assert.deepEqual(byName.RomanUpperNumericSequence.preview, ["I", "II", "III", "IV", "V"]);
  assert.deepEqual(byName.AlphaLowerNumericSequence.preview, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(byName.CyrillicUpperCharacterSequence.preview, ["А", "Б", "В", "Г", "Д"]);

  const unknownArgument = await client.call(toolCall(2, "list_sequences", { extra: true }));
  assert.equal(unknownArgument.error.code, -32602);
  assert.equal(await client.close(), 0);
});

test("explain_label returns the manifest record or a tool error", async (t) => {
  const client = startMcp(t);
  const profile = readText(PROFILE_LML);
  const document = JSON.parse(readText(GOLDEN_TREE));
  const manifest = readJson(GOLDEN_MANIFEST);

  const scope = await client.call(
    toolCall(1, "explain_label", { profile, document, element_id: "scope" }),
  );
  assert.deepEqual(payload(scope), { ...manifest.scope, anchor: null });
  assert.deepEqual(Object.keys(payload(scope)), [
    "assignment",
    "reference",
    "hierarchical",
    "sequence_value",
    "position",
    "labeller_id",
    "anchor",
  ]);

  const annex = await client.call(
    toolCall(2, "explain_label", { profile, document, element_id: "annex_a" }),
  );
  assert.deepEqual(payload(annex), { ...manifest.annex_a, anchor: null });

  // A document JSON string and a host vocabulary work here too.
  const french = await client.call(
    toolCall(3, "explain_label", {
      profile: readText(VOCAB_YAML),
      format: "yaml",
      document: readText(VOCAB_TREE),
      element_id: "c1",
      labels: readJson(VOCAB_FRENCH),
    }),
  );
  assert.deepEqual(payload(french), {
    assignment: "Article 1",
    reference: "Article 1",
    hierarchical: "1",
    sequence_value: "1",
    position: 1,
    labeller_id: "clause_labeller",
    anchor: null,
  });

  // An element in the document the profile does not label, and an id
  // not in the document, are tool errors with distinct codes.
  const unlabeled = await client.call(
    toolCall(4, "explain_label", { profile, document, element_id: "doc" }),
  );
  assert.match(toolErrorText(unlabeled), /^KALEIDL_NO_LABEL: element "doc" has no label/);
  const unknown = await client.call(
    toolCall(5, "explain_label", { profile, document, element_id: "nope" }),
  );
  assert.match(toolErrorText(unknown), /^KALEIDL_UNKNOWN_ELEMENT: no element with id "nope"/);

  // Bad profile, missing/empty element_id and unknown arguments.
  const badProfile = await client.call(
    toolCall(6, "explain_label", { profile: "nonsense {{", document, element_id: "scope" }),
  );
  assert.match(toolErrorText(badProfile), /^KALEIDL_PARSE_ERROR: Parse failed/);
  const missing = await client.call(toolCall(7, "explain_label", { profile, document }));
  assert.equal(missing.error.code, -32602);
  const empty = await client.call(
    toolCall(8, "explain_label", { profile, document, element_id: "" }),
  );
  assert.equal(empty.error.code, -32602);
  const extra = await client.call(
    toolCall(9, "explain_label", { profile, document, element_id: "scope", extra: 1 }),
  );
  assert.equal(extra.error.code, -32602);
  assert.equal(await client.close(), 0);
});

test("lint_document returns the document lint findings", async (t) => {
  const client = startMcp(t);
  const tree = readJson(DOCUMENT_LINT_TREE);
  const expected = readJson(DOCUMENT_LINT_FINDINGS);

  const fromObject = await client.call(toolCall(1, "lint_document", { document: tree }));
  assert.deepEqual(payload(fromObject), { findings: expected });

  const fromString = await client.call(
    toolCall(2, "lint_document", { document: readText(DOCUMENT_LINT_TREE) }),
  );
  assert.deepEqual(payload(fromString), { findings: expected });

  const findings = payload(fromObject).findings as any[];
  for (const finding of findings) {
    assert.deepEqual(Object.keys(finding), ["code", "severity", "element", "message"]);
  }

  // A clean tree has no findings.
  const golden = await client.call(
    toolCall(3, "lint_document", { document: readJson(GOLDEN_TREE) }),
  );
  assert.deepEqual(payload(golden), { findings: [] });

  // Bad documents are tool errors; a missing document is invalid params.
  const badDocument = await client.call(
    toolCall(4, "lint_document", { document: "{not json" }),
  );
  assert.match(toolErrorText(badDocument), /^KALEIDL_PARSE_ERROR: document is not valid JSON/);
  const notAnObject = await client.call(toolCall(5, "lint_document", { document: "[]" }));
  assert.match(toolErrorText(notAnObject), /^KALEIDL_PARSE_ERROR: a document is a JSON object/);
  const noType = await client.call(
    toolCall(6, "lint_document", { document: { root: { id: "d" } } }),
  );
  assert.match(
    toolErrorText(noType),
    /^KALEIDL_PARSE_ERROR: a document element is a JSON object with a type/,
  );
  const missing = await client.call(toolCall(7, "lint_document", {}));
  assert.equal(missing.error.code, -32602);
  const extra = await client.call(
    toolCall(8, "lint_document", { document: tree, extra: true }),
  );
  assert.equal(extra.error.code, -32602);
  assert.equal(await client.close(), 0);
});

test("label_report returns the error-tolerant report and resolves host labels", async (t) => {
  const client = startMcp(t);
  const lml = readText(ANCHORS_LML);
  const yaml = readText(ANCHORS_YAML);
  const tree = readJson(LABEL_REPORT_TREE);
  const expected = readJson(LABEL_REPORT_EXPECTED);

  const fromLml = await client.call(toolCall(1, "label_report", { profile: lml, document: tree }));
  assert.deepEqual(payload(fromLml), expected);
  assert.deepEqual(Object.keys(payload(fromLml)), ["labels", "anchors", "errors"]);
  assert.deepEqual(Object.keys(payload(fromLml).labels), ["c1", "n1", "r_good", "c2"]);
  assert.deepEqual(Object.keys(payload(fromLml).anchors), ["c1", "n1", "r_good", "c2"]);

  const fromYaml = await client.call(
    toolCall(2, "label_report", {
      profile: yaml,
      format: "yaml",
      document: JSON.stringify(tree),
    }),
  );
  assert.deepEqual(payload(fromYaml), expected);

  // The optional host vocabulary resolves {token} placeholders.
  const french = await client.call(
    toolCall(3, "label_report", {
      profile: readText(VOCAB_LML),
      document: readJson(VOCAB_TREE),
      labels: readJson(VOCAB_FRENCH),
    }),
  );
  assert.deepEqual(payload(french), {
    labels: readJson(VOCAB_FRENCH_LABELS),
    anchors: {},
    errors: [],
  });

  // A bad profile or an unparsable document is a tool error.
  const badProfile = await client.call(
    toolCall(4, "label_report", { profile: "nonsense {{", document: tree }),
  );
  assert.match(toolErrorText(badProfile), /^KALEIDL_PARSE_ERROR: Parse failed/);
  const badDocument = await client.call(
    toolCall(5, "label_report", { profile: lml, document: "{not json" }),
  );
  assert.match(toolErrorText(badDocument), /^KALEIDL_PARSE_ERROR: document is not valid JSON/);

  const missing = await client.call(toolCall(6, "label_report", { profile: lml }));
  assert.equal(missing.error.code, -32602);
  const extra = await client.call(
    toolCall(7, "label_report", { profile: lml, document: tree, extra: 1 }),
  );
  assert.equal(extra.error.code, -32602);
  assert.equal(await client.close(), 0);
});

test("list_conventions and get_convention expose the convention library", async (t) => {
  const client = startMcp(t);
  const catalogue = readJson(CONVENTIONS_FILE) as {
    schema: string;
    conventions: Array<{
      id: string;
      title: string;
      description: string;
      lml: string;
      yaml: string;
    }>;
  };

  const listed = payload(await client.call(toolCall(1, "list_conventions", {})));
  assert.deepEqual(
    listed.conventions,
    catalogue.conventions.map(({ id, title, description }) => ({ id, title, description })),
  );
  assert.deepEqual(
    listed.conventions.map((entry: any) => entry.id),
    ["ietf-rfc", "ieee-sa", "legal", "patents", "academic", "book", "markdown-docs"],
  );
  for (const entry of listed.conventions) {
    assert.deepEqual(Object.keys(entry), ["id", "title", "description"]);
  }

  const legal = payload(await client.call(toolCall(2, "get_convention", { id: "legal" })));
  const raw = catalogue.conventions.find((entry) => entry.id === "legal")!;
  assert.deepEqual(legal, {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    lml: raw.lml,
    yaml: raw.yaml,
  });
  assert.deepEqual(Object.keys(legal), ["id", "title", "description", "lml", "yaml"]);

  // An unknown id is a tool error; missing, empty or non-string ids and
  // unknown arguments are invalid params.
  const unknown = await client.call(toolCall(3, "get_convention", { id: "nope" }));
  assert.match(
    toolErrorText(unknown),
    /^KALEIDL_UNKNOWN_CONVENTION: no convention with id "nope"$/,
  );
  const invalid = [{}, { id: "" }, { id: 42 }, { id: "legal", extra: true }];
  for (const [index, args] of invalid.entries()) {
    const response = await client.call(toolCall(4 + index, "get_convention", args));
    assert.equal(response.error.code, -32602, JSON.stringify(args));
  }
  assert.equal(await client.close(), 0);
});

test("list_flavors and get_flavor expose the Metanorma flavor corpus", async (t) => {
  const client = startMcp(t);
  const catalogue = readJson(FLAVORS_FILE) as {
    schema: string;
    flavors: Array<{
      id: string;
      title: string;
      description: string;
      lml: string;
      yaml: string;
      upstream: unknown;
      home: string;
    }>;
  };

  const listed = payload(await client.call(toolCall(1, "list_flavors", {})));
  assert.equal(listed.flavors.length, 36);
  assert.deepEqual(
    listed.flavors,
    catalogue.flavors.map(({ id, title, description }) => ({ id, title, description })),
  );
  assert.equal(listed.flavors[0].id, "bipm");
  assert.equal(listed.flavors[35].id, "wmo");
  for (const entry of listed.flavors) {
    assert.deepEqual(Object.keys(entry), ["id", "title", "description"]);
  }

  const iso = payload(await client.call(toolCall(2, "get_flavor", { id: "iso" })));
  const raw = catalogue.flavors.find((entry) => entry.id === "iso")!;
  assert.deepEqual(iso, {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    lml: raw.lml,
    yaml: raw.yaml,
  });
  assert.deepEqual(Object.keys(iso), ["id", "title", "description", "lml", "yaml"]);

  const unknown = await client.call(toolCall(3, "get_flavor", { id: "nope" }));
  assert.match(toolErrorText(unknown), /^KALEIDL_UNKNOWN_FLAVOR: no flavor with id "nope"$/);
  const invalid = [{}, { id: "" }, { id: 42 }, { id: "iso", extra: true }];
  for (const [index, args] of invalid.entries()) {
    const response = await client.call(toolCall(4 + index, "get_flavor", args));
    assert.equal(response.error.code, -32602, JSON.stringify(args));
  }
  assert.equal(await client.close(), 0);
});

test("protocol errors: unknown method, invalid request, invalid params, parse error", async (t) => {
  const client = startMcp(t);

  const unknownMethod = await client.call(request(1, "logging/setLevel", { level: "info" }));
  assert.equal(unknownMethod.jsonrpc, "2.0");
  assert.equal(unknownMethod.id, 1);
  assert.equal(unknownMethod.error.code, -32601);
  assert.match(unknownMethod.error.message, /Method not found/);

  // Invalid JSON: parse error with a null id.
  client.writeRaw("{not json\n");
  const parseError = await client.next();
  assert.deepEqual(
    { jsonrpc: parseError.jsonrpc, id: parseError.id, code: parseError.error.code },
    { jsonrpc: "2.0", id: null, code: -32700 },
  );
  assert.match(parseError.error.message, /Parse error/);

  // Wrong protocol version in the envelope.
  const badVersion = await client.call({ jsonrpc: "1.0", id: 2, method: "ping" });
  assert.equal(badVersion.id, 2);
  assert.equal(badVersion.error.code, -32600);
  const noMethod = await client.call({ jsonrpc: "2.0", id: 3 });
  assert.equal(noMethod.id, 3);
  assert.equal(noMethod.error.code, -32600);
  // A batch array is not a valid single JSON-RPC message.
  const batch = await client.call([request(4, "ping")]);
  assert.equal(batch.id, null);
  assert.equal(batch.error.code, -32600);

  // Invalid params: unknown tool, missing name, non-object arguments.
  const unknownTool = await client.call(toolCall(5, "no_such_tool", {}));
  assert.equal(unknownTool.error.code, -32602);
  const missingName = await client.call({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { arguments: {} },
  });
  assert.equal(missingName.error.code, -32602);
  const badArguments = await client.call({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: { name: "list_sequences", arguments: "nope" },
  });
  assert.equal(badArguments.error.code, -32602);
  const noParams = await client.call({ jsonrpc: "2.0", id: 8, method: "tools/call" });
  assert.equal(noParams.error.code, -32602);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("the help text lists mcp and mcp rejects positional arguments", () => {
  const spawnCli = (args: string[]) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "--import", "tsx", CLI, ...args], {
      cwd: ROOT,
      encoding: "utf-8",
    });
  const help = spawnCli(["help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^  mcp\n/m);
  const extra = spawnCli(["mcp", "extra"]);
  assert.equal(extra.status, 2);
  assert.match(extra.stderr, /usage: kaleidl mcp/);
});

// ---------------------------------------------------------------------------
// MCP 2026-07-28: dual-era stateless protocol (kaleidl/kaleidl-ts#161)
// ---------------------------------------------------------------------------

function modernMeta(version: unknown = MODERN_PROTOCOL_VERSION): Record<string, unknown> {
  return {
    [META_PROTOCOL_VERSION]: version,
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
    [META_CLIENT_CAPABILITIES]: {},
  };
}

function modernRequest(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
  meta: Record<string, unknown> = modernMeta(),
) {
  return { jsonrpc: "2.0", id, method, params: { ...params, _meta: meta } };
}

const modernToolCall = (id: number | string, name: string, args?: unknown) =>
  modernRequest(id, "tools/call", { name, ...(args === undefined ? {} : { arguments: args }) });

const ALL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

test("2026-07-28 server/discover returns versions, capabilities, serverInfo and caching hints", async (t) => {
  const client = startMcp(t);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  const serverInfo = { name: "kaleidl", version: pkg.version };

  const discovered = await client.call(modernRequest(1, "server/discover"));
  assert.equal(discovered.jsonrpc, "2.0");
  assert.equal(discovered.id, 1);
  const result = discovered.result;
  assert.equal(result.resultType, "complete");
  assert.deepEqual(result.supportedVersions, ALL_VERSIONS);
  assert.deepEqual(result.capabilities, STDIO_CAPABILITIES);
  // The MCP Apps extension is advertised in capabilities.extensions in
  // the 2026-07-28 era as well.
  assert.deepEqual(result.capabilities.extensions, {
    "io.modelcontextprotocol/ui": {},
  });
  assert.deepEqual(result.capabilities.extensions[MCP_APP_EXTENSION], {});
  assert.equal(typeof result.instructions, "string");
  assert.ok(result.instructions.length > 0);
  assert.deepEqual(result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.equal(result.ttlMs, MCP_DISCOVER_TTL_MS);
  assert.equal(result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(Object.keys(result).sort(), [
    "_meta",
    "cacheScope",
    "capabilities",
    "instructions",
    "resultType",
    "supportedVersions",
    "ttlMs",
  ]);

  // An unsupported or unknown requested version is UnsupportedProtocolVersionError
  // (-32022) listing the versions the server does support.
  for (const version of ["1900-01-01", "2027-01-01", "2025-06-18"]) {
    const unsupported = await client.call(
      modernRequest(2, "server/discover", {}, modernMeta(version)),
    );
    assert.equal(unsupported.id, 2);
    assert.equal(unsupported.error.code, UNSUPPORTED_PROTOCOL_VERSION, version);
    assert.equal(unsupported.error.code, -32022, version);
    assert.equal(unsupported.error.message, "Unsupported protocol version", version);
    assert.deepEqual(
      unsupported.error.data,
      { supported: ALL_VERSIONS, requested: version },
      version,
    );
  }

  // Missing or malformed required _meta fields are invalid params (-32602).
  const withoutCapabilities = await client.call(
    modernRequest(3, "ping", {}, { [META_PROTOCOL_VERSION]: MODERN_PROTOCOL_VERSION }),
  );
  assert.equal(withoutCapabilities.error.code, -32602);
  assert.match(withoutCapabilities.error.message, /io\.modelcontextprotocol\/clientCapabilities/);
  const withoutVersion = await client.call(
    modernRequest(4, "ping", {}, { [META_CLIENT_CAPABILITIES]: {} }),
  );
  assert.equal(withoutVersion.error.code, -32602);
  assert.match(withoutVersion.error.message, /io\.modelcontextprotocol\/protocolVersion/);
  const nonStringVersion = await client.call(
    modernRequest(5, "ping", {}, modernMeta(20260728)),
  );
  assert.equal(nonStringVersion.error.code, -32602);
  const nonObjectCapabilities = await client.call(
    modernRequest(6, "ping", {}, {
      [META_PROTOCOL_VERSION]: MODERN_PROTOCOL_VERSION,
      [META_CLIENT_CAPABILITIES]: "none",
    }),
  );
  assert.equal(nonObjectCapabilities.error.code, -32602);

  // A message with no per-request _meta is served under legacy semantics on
  // the same process: the era is a property of each request.
  const legacyPing = await client.call(request(7, "ping"));
  assert.deepEqual(legacyPing, { jsonrpc: "2.0", id: 7, result: {} });

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("2026-07-28 ping, tools/list and tools/call carry resultType and serverInfo", async (t) => {
  const client = startMcp(t);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  const serverInfo = { name: "kaleidl", version: pkg.version };

  // ping: resultType "complete" and the serverInfo _meta, nothing else.
  const ping = await client.call(modernRequest(1, "ping"));
  assert.deepEqual(ping, {
    jsonrpc: "2.0",
    id: 1,
    result: { resultType: "complete", _meta: { [META_SERVER_INFO]: serverInfo } },
  });

  // tools/list: the twelve tools in a deterministic order, with ttlMs and
  // cacheScope; the legacy tools/list stays exactly { tools }.
  const listed = await client.call(modernRequest(2, "tools/list"));
  assert.equal(listed.result.resultType, "complete");
  assert.deepEqual(listed.result.tools, MCP_TOOLS);
  assert.equal(listed.result.tools.length, 12);
  assert.equal(listed.result.ttlMs, MCP_TOOLS_LIST_TTL_MS);
  assert.equal(listed.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(listed.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.deepEqual(Object.keys(listed.result).sort(), [
    "_meta",
    "cacheScope",
    "resultType",
    "tools",
    "ttlMs",
  ]);
  const listedAgain = await client.call(modernRequest(3, "tools/list"));
  assert.deepEqual(listedAgain.result, listed.result);
  assert.deepEqual(
    listedAgain.result.tools.map((tool: any) => tool.name),
    MCP_TOOLS.map((tool) => tool.name),
  );

  const legacyListed = await client.call(request(4, "tools/list"));
  assert.deepEqual(Object.keys(legacyListed.result), ["tools"]);
  assert.deepEqual(legacyListed.result, { tools: MCP_TOOLS });

  // tools/call: same text payload as the legacy era, wrapped with
  // resultType and serverInfo; the legacy result has neither.
  const convention = await client.call(
    modernToolCall(5, "get_convention", { id: "ietf-rfc" }),
  );
  assert.equal(convention.result.resultType, "complete");
  assert.deepEqual(convention.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.equal(convention.result.isError, undefined);
  assert.equal(convention.result.content.length, 1);
  assert.equal(convention.result.content[0].type, "text");
  assert.equal(JSON.parse(convention.result.content[0].text).id, "ietf-rfc");
  const legacyConvention = await client.call(toolCall(6, "get_convention", { id: "ietf-rfc" }));
  assert.deepEqual(Object.keys(legacyConvention.result), ["content", "structuredContent"]);
  assert.equal(
    legacyConvention.result.content[0].text,
    convention.result.content[0].text,
  );
  assert.deepEqual(legacyConvention.result.structuredContent, convention.result.structuredContent);

  // A labeling tool works unchanged in the modern era.
  const labelled = await client.call(
    modernToolCall(7, "label_document", {
      profile: readText(PROFILE_LML),
      document: readText(GOLDEN_TREE),
    }),
  );
  assert.deepEqual(payload(labelled), readJson(GOLDEN_LABELS));
  assert.equal(labelled.result.resultType, "complete");

  // A tool execution failure stays a successful result (isError: true) with
  // resultType and _meta.
  const failed = await client.call(
    modernToolCall(8, "get_convention", { id: "nope" }),
  );
  assert.equal(failed.result.resultType, "complete");
  assert.equal(failed.result.isError, true);
  assert.match(failed.result.content[0].text, /^KALEIDL_UNKNOWN_CONVENTION: /);
  assert.equal(
    Object.prototype.hasOwnProperty.call(failed.result, "structuredContent"),
    false,
    "a modern tool error carries no structuredContent",
  );
  assert.deepEqual(failed.result._meta, { [META_SERVER_INFO]: serverInfo });

  // Argument errors are JSON-RPC invalid params (-32602) in the modern era too.
  const unknownTool = await client.call(
    modernRequest(9, "tools/call", { name: "no_such_tool", arguments: {} }),
  );
  assert.equal(unknownTool.error.code, -32602);
  const missingName = await client.call(
    modernRequest(10, "tools/call", { arguments: {} }),
  );
  assert.equal(missingName.error.code, -32602);
  const extraArgument = await client.call(
    modernRequest(11, "tools/call", { name: "list_sequences", arguments: { extra: true } }),
  );
  assert.equal(extraArgument.error.code, -32602);

  // Methods outside the 2026 surface are unknown in the modern era —
  // including the legacy initialize handshake.
  const unknownModern = await client.call(modernRequest(12, "logging/setLevel", { level: "info" }));
  assert.equal(unknownModern.error.code, -32601);
  assert.match(unknownModern.error.message, /Method not found/);
  const initializeModern = await client.call(
    modernRequest(13, "initialize", { protocolVersion: MODERN_PROTOCOL_VERSION }),
  );
  assert.equal(initializeModern.error.code, -32601);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("dual-era: legacy initialize keeps working and negotiates 2025-11-25", async (t) => {
  const client = startMcp(t);

  const init = await client.call(
    request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    }),
  );
  assert.equal(init.result.protocolVersion, "2025-11-25");
  assert.deepEqual(init.result.capabilities, STDIO_CAPABILITIES);
  assert.equal(init.result.resultType, undefined);
  assert.equal(init.result._meta, undefined);

  // Legacy ping, tools/list and tools/call keep their exact legacy shapes.
  const ping = await client.call(request(2, "ping"));
  assert.deepEqual(ping, { jsonrpc: "2.0", id: 2, result: {} });
  const listed = await client.call(request(3, "tools/list"));
  assert.deepEqual(Object.keys(listed.result), ["tools"]);
  const called = await client.call(toolCall(4, "list_sequences", {}));
  assert.deepEqual(Object.keys(called.result), ["content", "structuredContent"]);

  // The same process serves a 2026-era request without any initialize.
  const discovered = await client.call(modernRequest(5, "server/discover"));
  assert.equal(discovered.result.resultType, "complete");
  assert.deepEqual(discovered.result.supportedVersions, ALL_VERSIONS);

  assert.equal(await client.close(), 0);
});


// ---------------------------------------------------------------------------
// Structured tool output, resources and prompts (kaleidl/kaleidl-ts#162)
// ---------------------------------------------------------------------------

test("every tool returns structuredContent conforming to its outputSchema", async (t) => {
  const client = startMcp(t);
  const lml = readText(PROFILE_LML);
  const yaml = readText(PROFILE_YAML);
  const tree = readText(GOLDEN_TREE);
  const expectedInstances = Object.keys(loadProfile(yaml).instances).length;

  // Success path for all twelve tools: structuredContent equals the parsed
  // text item and validates against the tool's outputSchema.
  assert.deepEqual(
    assertStructured(await client.call(toolCall(1, "validate_profile", { profile: lml })), "validate_profile"),
    { valid: true, instances: expectedInstances, errors: [] },
  );
  const invalidProfile = assertStructured(
    await client.call(toolCall(2, "validate_profile", { profile: "schema: nope\ninstances: []\n", format: "yaml" })),
    "validate_profile",
  );
  assert.equal(invalidProfile.valid, false);
  assert.equal(invalidProfile.errors[0].code, "KALEIDL_PARSE_ERROR");

  const linted = await client.call(toolCall(3, "lint_profile", { profile: SMELLY_YAML, format: "yaml" }));
  assert.ok(assertStructured(linted, "lint_profile").findings.length > 0);

  assert.deepEqual(
    assertStructured(await client.call(toolCall(4, "label_document", { profile: lml, document: tree })), "label_document"),
    readJson(GOLDEN_LABELS),
  );

  assert.equal(
    typeof assertStructured(
      await client.call(toolCall(5, "format_lml", { profile: yaml, format: "yaml" })),
      "format_lml",
    ).lml,
    "string",
  );

  assert.equal(
    assertStructured(await client.call(toolCall(6, "list_sequences", {})), "list_sequences").sequences.length,
    34,
  );

  assert.equal(
    assertStructured(
      await client.call(toolCall(7, "explain_label", { profile: lml, document: tree, element_id: "scope" })),
      "explain_label",
    ).assignment,
    "1",
  );

  assert.ok(
    assertStructured(
      await client.call(toolCall(8, "lint_document", { document: readJson(DOCUMENT_LINT_TREE) })),
      "lint_document",
    ).findings.length > 0,
  );

  assert.ok(
    assertStructured(
      await client.call(toolCall(9, "label_report", { profile: readText(ANCHORS_LML), document: readJson(LABEL_REPORT_TREE) })),
      "label_report",
    ).errors.length > 0,
  );

  assert.equal(
    assertStructured(await client.call(toolCall(10, "list_conventions", {})), "list_conventions").conventions.length,
    7,
  );

  assert.equal(
    assertStructured(await client.call(toolCall(11, "get_convention", { id: "ietf-rfc" })), "get_convention").id,
    "ietf-rfc",
  );

  assert.equal(
    assertStructured(await client.call(toolCall(12, "list_flavors", {})), "list_flavors").flavors.length,
    36,
  );

  assert.equal(
    assertStructured(await client.call(toolCall(13, "get_flavor", { id: "iso" })), "get_flavor").id,
    "iso",
  );

  // Error paths: `isError: true`, the `CODE: message` text item, and no
  // structuredContent (the error text does not conform to outputSchema).
  const errorCases: Array<[string, unknown]> = [
    ["lint_profile", { profile: "nonsense {{" }],
    ["label_document", { profile: lml, document: "{not json" }],
    ["format_lml", { profile: "nonsense {{" }],
    ["explain_label", { profile: lml, document: tree, element_id: "nope" }],
    ["lint_document", { document: "{not json" }],
    ["label_report", { profile: lml, document: "{not json" }],
    ["get_convention", { id: "nope" }],
    ["get_flavor", { id: "nope" }],
  ];
  for (const [index, [name, args]] of errorCases.entries()) {
    const response = await client.call(toolCall(20 + index, name, args));
    assert.match(toolErrorText(response), /^KALEIDL_[A-Z_]+: /, name);
  }

  assert.equal(await client.close(), 0);
});

test("tools/list declares the MCP App view on the labeling tools in both eras", async (t) => {
  const client = startMcp(t);
  const viewTools = ["label_document", "explain_label", "lint_document", "label_report"];

  for (const [id, message] of [
    [1, request(1, "tools/list")],
    [2, modernRequest(2, "tools/list")],
  ] as const) {
    const response = await client.call(message);
    const tools = response.result.tools as any[];
    assert.equal(tools.length, 12, `tools/list #${id} lists the twelve tools`);
    const declared = tools
      .filter((tool) => tool._meta !== undefined)
      .map((tool) => tool.name);
    assert.deepEqual(declared, viewTools, `tools/list #${id} declares the view on the labeling tools`);
    for (const tool of tools) {
      if (viewTools.includes(tool.name)) {
        assert.deepEqual(tool._meta, {
          ui: { resourceUri: MCP_APP_RESOURCE_URI },
        });
        assert.equal(tool._meta.ui.resourceUri, "ui://kaleidl/label-manifest.html");
      } else {
        assert.equal(tool._meta, undefined, `${tool.name} carries no _meta`);
      }
    }
    // title, outputSchema and annotations are unchanged alongside _meta.
    assert.equal(typeof response.result.tools[0].title, "string");
    for (const tool of tools) {
      assert.equal(tool.outputSchema.$schema, JSON_SCHEMA_DIALECT);
      assert.deepEqual(tool.annotations, TOOL_ANNOTATIONS);
    }
  }

  // The tool list is static and not gated on the client's capabilities:
  // a modern client that does not advertise the MCP Apps extension
  // (clientCapabilities: {}) still gets the same _meta.ui declarations —
  // a host without MCP Apps ignores them.
  const plainClient = await client.call(
    modernRequest(3, "tools/list", {}, {
      [META_PROTOCOL_VERSION]: MODERN_PROTOCOL_VERSION,
      [META_CLIENT_CAPABILITIES]: {},
    }),
  );
  assert.deepEqual(
    plainClient.result.tools
      .filter((tool: any) => tool._meta !== undefined)
      .map((tool: any) => tool.name),
    viewTools,
  );

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("resources/list, resources/templates/list and resources/read expose the catalogues", async (t) => {
  const client = startMcp(t);

  const listed = await client.call(request(1, "resources/list"));
  assert.deepEqual(listed.result, { resources: MCP_RESOURCES });
  assert.deepEqual(
    listed.result.resources.map((resource: any) => resource.uri),
    [
      "kaleidl://sequences",
      "kaleidl://conventions",
      "kaleidl://flavors",
      "ui://kaleidl/label-manifest.html",
    ],
  );
  for (const resource of listed.result.resources) {
    if (resource.uri === MCP_APP_RESOURCE_URI) {
      assert.equal(resource.mimeType, MCP_APP_MIME_TYPE);
      assert.deepEqual(resource._meta, MCP_APP_UI_META);
    } else {
      assert.equal(resource.mimeType, MCP_RESOURCE_MIME_TYPE);
      assert.equal(resource._meta, undefined);
    }
    assert.equal(typeof resource.name, "string");
    assert.ok(resource.name.length > 0);
    assert.ok(resource.title.length > 0);
    assert.ok(resource.description.length > 0);
  }

  const templates = await client.call(request(2, "resources/templates/list"));
  assert.deepEqual(templates.result, { resourceTemplates: MCP_RESOURCE_TEMPLATES });
  assert.deepEqual(
    templates.result.resourceTemplates.map((template: any) => template.uriTemplate),
    ["kaleidl://conventions/{id}", "kaleidl://flavors/{id}"],
  );
  for (const template of templates.result.resourceTemplates) {
    assert.equal(template.mimeType, "application/json");
    assert.ok(template.title.length > 0);
    assert.ok(template.description.length > 0);
  }

  const read = async (id: number, uri: string): Promise<any> => {
    const response = await client.call(request(id, "resources/read", { uri }));
    assert.equal(response.result.contents.length, 1);
    const [content] = response.result.contents;
    assert.equal(content.uri, uri);
    assert.equal(content.mimeType, "application/json");
    assert.equal(typeof content.text, "string");
    assert.equal(content.blob, undefined);
    return JSON.parse(content.text);
  };

  // kaleidl://sequences matches list_sequences.
  const sequences = await read(3, "kaleidl://sequences");
  assert.equal(sequences.sequences.length, 34);
  assert.deepEqual(sequences, payload(await client.call(toolCall(4, "list_sequences", {}))));

  // kaleidl://conventions matches list_conventions and lists the seven ids.
  const conventions = await read(5, "kaleidl://conventions");
  assert.equal(conventions.conventions.length, 7);
  assert.deepEqual(
    conventions.conventions.map((entry: any) => entry.id),
    ["ietf-rfc", "ieee-sa", "legal", "patents", "academic", "book", "markdown-docs"],
  );
  assert.deepEqual(conventions, payload(await client.call(toolCall(6, "list_conventions", {}))));

  // kaleidl://conventions/{id} matches get_convention.
  const ietf = await read(7, "kaleidl://conventions/ietf-rfc");
  assert.deepEqual(ietf, payload(await client.call(toolCall(8, "get_convention", { id: "ietf-rfc" }))));
  assert.deepEqual(Object.keys(ietf), ["id", "title", "description", "lml", "yaml"]);

  // kaleidl://flavors matches list_flavors and lists the 36 ids.
  const flavorCatalogue = await read(9, "kaleidl://flavors");
  assert.equal(flavorCatalogue.flavors.length, 36);
  assert.equal(flavorCatalogue.flavors[0].id, "bipm");
  assert.equal(flavorCatalogue.flavors[35].id, "wmo");
  assert.deepEqual(flavorCatalogue, payload(await client.call(toolCall(10, "list_flavors", {}))));

  // kaleidl://flavors/{id} matches get_flavor.
  const iso = await read(11, "kaleidl://flavors/iso");
  assert.deepEqual(iso, payload(await client.call(toolCall(12, "get_flavor", { id: "iso" }))));
  assert.deepEqual(Object.keys(iso), ["id", "title", "description", "lml", "yaml"]);

  // Unknown resources are JSON-RPC -32602 with the requested URI in data.
  const unknownUris = [
    "kaleidl://nope",
    "kaleidl://conventions/nope",
    "kaleidl://conventions/ietf-rfc/extra",
    "kaleidl://conventions/",
    "kaleidl://flavors/nope",
    "kaleidl://flavors/",
    "file:///tmp/x",
    "",
  ];
  for (const [index, uri] of unknownUris.entries()) {
    const response = await client.call(request(20 + index, "resources/read", { uri }));
    assert.equal(response.error.code, -32602, uri);
    assert.equal(response.error.message, "Resource not found");
    assert.deepEqual(response.error.data, { uri });
  }

  // A missing or non-string uri is invalid params (-32602).
  const missingUri = await client.call(request(40, "resources/read", {}));
  assert.equal(missingUri.error.code, -32602);
  const nonStringUri = await client.call(request(41, "resources/read", { uri: 42 }));
  assert.equal(nonStringUri.error.code, -32602);
  const noParams = await client.call(request(42, "resources/read"));
  assert.equal(noParams.error.code, -32602);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("resources/read serves the MCP App view as self-contained HTML with a default-deny CSP", async (t) => {
  const client = startMcp(t);

  const listed = await client.call(request(1, "resources/list"));
  const view = listed.result.resources.find((resource: any) => resource.uri === MCP_APP_RESOURCE_URI);
  assert.ok(view, "resources/list carries the ui:// view resource");
  assert.equal(view.name, "label-manifest");
  assert.equal(view.mimeType, "text/html;profile=mcp-app");
  assert.equal(view.mimeType, MCP_APP_MIME_TYPE);
  assert.deepEqual(view._meta, MCP_APP_UI_META);
  // Default-deny CSP: no external origins on any directive.
  assert.deepEqual(view._meta.ui.csp, {
    connectDomains: [],
    resourceDomains: [],
    frameDomains: [],
    baseUriDomains: [],
  });
  assert.equal(view._meta.ui.prefersBorder, true);

  const response = await client.call(
    request(2, "resources/read", { uri: MCP_APP_RESOURCE_URI }),
  );
  assert.equal(response.result.contents.length, 1);
  const [content] = response.result.contents;
  assert.equal(content.uri, MCP_APP_RESOURCE_URI);
  assert.equal(content.mimeType, MCP_APP_MIME_TYPE);
  assert.equal(content.blob, undefined);
  assert.equal(content.text, MCP_APP_HTML);
  assert.deepEqual(content._meta, MCP_APP_UI_META);

  const html = content.text as string;
  assert.ok(html.startsWith("<!DOCTYPE html>"));
  // The ext-apps App client and the view script are inlined: exactly one
  // script element, no external script, stylesheet, font, image, import
  // or network origin in the markup or styles.
  assert.equal(html.match(/<script\b/gi)?.length, 1);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i);
  assert.doesNotMatch(html, /<link\b/i);
  assert.doesNotMatch(html, /@import/i);
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//i);
  assert.doesNotMatch(html, /url\(\s*["']?\s*(?:https?:)?\/\//i);
  const markup = html.slice(0, html.indexOf("<script>"));
  assert.doesNotMatch(markup, /https?:\/\//i, "the static markup loads nothing external");
  assert.doesNotMatch(html, /\bfetch\s*\(/);
  // The bundle is the official App protocol plus the view: the MCP Apps
  // handshake and tool-result notification, and the view's own tables
  // and error state.
  assert.match(html, /ui\/initialize/);
  assert.match(html, /ui\/notifications\/tool-result/);
  assert.match(html, /window\.parent/);
  assert.match(html, /Label manifest/);
  assert.match(html, /Manifest record/);
  assert.match(html, /Rendering errors/);
  assert.match(html, /Tool error/);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("prompts/list and prompts/get serve the three worked prompts", async (t) => {
  const client = startMcp(t);

  const listed = await client.call(request(1, "prompts/list"));
  assert.deepEqual(listed.result, { prompts: MCP_PROMPTS });
  assert.deepEqual(
    listed.result.prompts.map((prompt: any) => prompt.name),
    ["label-document", "validate-profile", "choose-profile"],
  );
  const byName = Object.fromEntries(
    listed.result.prompts.map((prompt: any) => [prompt.name, prompt]),
  );
  for (const prompt of listed.result.prompts) {
    assert.ok(prompt.title.length > 0);
    assert.ok(prompt.description.length > 0);
    assert.ok(prompt.arguments.length > 0);
    for (const argument of prompt.arguments) {
      assert.equal(argument.required, true);
      assert.ok(argument.description.length > 0);
    }
  }
  assert.deepEqual(
    byName["label-document"].arguments.map((argument: any) => argument.name),
    ["profile", "document"],
  );
  assert.deepEqual(
    byName["validate-profile"].arguments.map((argument: any) => argument.name),
    ["profile"],
  );
  assert.deepEqual(
    byName["choose-profile"].arguments.map((argument: any) => argument.name),
    ["use_case"],
  );

  const label = await client.call(
    request(2, "prompts/get", {
      name: "label-document",
      arguments: { profile: "PROFILE-TEXT", document: '{"type":"document"}' },
    }),
  );
  assert.equal(label.result.description, byName["label-document"].description);
  assert.equal(label.result.messages.length, 1);
  assert.equal(label.result.messages[0].role, "user");
  assert.equal(label.result.messages[0].content.type, "text");
  assert.match(label.result.messages[0].content.text, /label_document/);
  assert.match(label.result.messages[0].content.text, /explain_label/);
  assert.match(label.result.messages[0].content.text, /PROFILE-TEXT/);
  assert.ok(label.result.messages[0].content.text.includes('{"type":"document"}'));

  const validate = await client.call(
    request(3, "prompts/get", {
      name: "validate-profile",
      arguments: { profile: "PROFILE-TEXT" },
    }),
  );
  assert.equal(validate.result.description, byName["validate-profile"].description);
  assert.equal(validate.result.messages[0].role, "user");
  assert.match(validate.result.messages[0].content.text, /validate_profile/);
  assert.match(validate.result.messages[0].content.text, /PROFILE-TEXT/);

  const choose = await client.call(
    request(4, "prompts/get", {
      name: "choose-profile",
      arguments: { use_case: "ISO standards numbering" },
    }),
  );
  assert.equal(choose.result.description, byName["choose-profile"].description);
  assert.match(choose.result.messages[0].content.text, /list_conventions/);
  assert.match(choose.result.messages[0].content.text, /list_flavors/);
  assert.match(choose.result.messages[0].content.text, /ISO standards numbering/);

  // Unknown prompt, missing required argument, non-string argument,
  // undeclared argument and malformed requests are invalid params (-32602).
  const invalidCases: Array<[unknown, RegExp]> = [
    [{ name: "nope" }, /unknown prompt/],
    [{ name: "label-document", arguments: { profile: "x" } }, /missing required argument "document"/],
    [{ name: "validate-profile" }, /missing required argument "profile"/],
    [{ name: "validate-profile", arguments: { profile: 42 } }, /must be a string/],
    [{ name: "validate-profile", arguments: { profile: "x", extra: "y" } }, /unknown argument "extra"/],
    [{ name: "validate-profile", arguments: "nope" }, /"arguments" must be an object/],
    [{ arguments: {} }, /"name" must be a string/],
  ];
  for (const [index, [params, pattern]] of invalidCases.entries()) {
    const response = await client.call(request(10 + index, "prompts/get", params));
    assert.equal(response.error.code, -32602, JSON.stringify(params));
    assert.match(response.error.message, pattern);
  }
  const noParams = await client.call(request(20, "prompts/get"));
  assert.equal(noParams.error.code, -32602);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("completion/complete suggests resource-template ids and prompt arguments", async (t) => {
  const client = startMcp(t);

  const completion = async (
    id: number,
    ref: unknown,
    argument: unknown,
    extra: Record<string, unknown> = {},
  ): Promise<any> => {
    const response = await client.call(
      request(id, "completion/complete", { ref, argument, ...extra }),
    );
    assert.equal(response.error, undefined, JSON.stringify(response));
    assert.deepEqual(Object.keys(response.result), ["completion"]);
    return response.result.completion;
  };

  const conventionIds = conventions().map((entry) => entry.id);
  const flavorIds = flavors().map((entry) => entry.id);
  assert.deepEqual(conventionIds, [
    "ietf-rfc",
    "ieee-sa",
    "legal",
    "patents",
    "academic",
    "book",
    "markdown-docs",
  ]);
  assert.equal(flavorIds.length, 36);
  assert.equal(flavorIds[0], "bipm");
  assert.equal(flavorIds[35], "wmo");

  // Resource template kaleidl://conventions/{id}: the seven convention ids in
  // catalogue order, prefix-filtered case-insensitively by argument.value.
  const conventionRef = { type: "ref/resource", uri: "kaleidl://conventions/{id}" };
  assert.deepEqual(
    await completion(1, conventionRef, { name: "id", value: "" }),
    { values: conventionIds, total: 7, hasMore: false },
  );
  assert.deepEqual(
    await completion(2, conventionRef, { name: "id", value: "i" }),
    { values: ["ietf-rfc", "ieee-sa"], total: 2, hasMore: false },
  );
  assert.deepEqual(
    await completion(3, conventionRef, { name: "id", value: "IEEE" }),
    { values: ["ieee-sa"], total: 1, hasMore: false },
  );
  assert.deepEqual(
    await completion(4, conventionRef, { name: "id", value: "zzz" }),
    { values: [], total: 0, hasMore: false },
  );

  // Resource template kaleidl://flavors/{id}: the 36 flavor ids.
  const flavorRef = { type: "ref/resource", uri: "kaleidl://flavors/{id}" };
  assert.deepEqual(
    await completion(5, flavorRef, { name: "id", value: "" }),
    { values: flavorIds, total: 36, hasMore: false },
  );
  assert.deepEqual(
    await completion(6, flavorRef, { name: "id", value: "I" }),
    {
      values: flavorIds.filter((id) => id.startsWith("i")),
      total: 10,
      hasMore: false,
    },
  );
  assert.deepEqual(
    await completion(7, flavorRef, { name: "id", value: "iso" }),
    { values: ["iso"], total: 1, hasMore: false },
  );
  // The filter is a prefix match, not a substring match.
  assert.deepEqual(
    await completion(8, flavorRef, { name: "id", value: "wf" }),
    { values: [], total: 0, hasMore: false },
  );

  // Prompt argument choose-profile/use_case: the built-in profile ids
  // (convention ids then flavor ids), prefix-filtered the same way.
  const chooseRef = { type: "ref/prompt", name: "choose-profile" };
  const profileIds = [...conventionIds, ...flavorIds];
  assert.deepEqual(
    await completion(9, chooseRef, { name: "use_case", value: "" }),
    { values: profileIds, total: 43, hasMore: false },
  );
  assert.deepEqual(
    await completion(10, chooseRef, { name: "use_case", value: "is" }),
    { values: ["iso"], total: 1, hasMore: false },
  );
  assert.deepEqual(
    await completion(11, chooseRef, { name: "use_case", value: "I" }),
    {
      values: profileIds.filter((id) => id.startsWith("i")),
      total: 12,
      hasMore: false,
    },
  );
  // context.arguments (already-resolved arguments) is accepted and does not
  // change the suggestion set.
  assert.deepEqual(
    await completion(
      12,
      chooseRef,
      { name: "use_case", value: "ie" },
      { context: { arguments: { profile: "anything" } } },
    ),
    {
      values: profileIds.filter((id) => id.startsWith("ie")),
      total: 5,
      hasMore: false,
    },
  );

  // Free-text prompt arguments complete to an empty value list.
  const freeText: Array<[string, string]> = [
    ["label-document", "profile"],
    ["label-document", "document"],
    ["validate-profile", "profile"],
  ];
  for (const [index, [promptName, argumentName]] of freeText.entries()) {
    for (const value of ["", "x"]) {
      assert.deepEqual(
        await completion(
          13 + index * 2,
          { type: "ref/prompt", name: promptName },
          { name: argumentName, value },
        ),
        { values: [], total: 0, hasMore: false },
        `${promptName}/${argumentName} value ${JSON.stringify(value)}`,
      );
    }
  }

  // Unknown prompt, unknown argument, unknown resource template, unknown ref
  // type and malformed requests are invalid params (-32602).
  const invalidCases: Array<[unknown, RegExp]> = [
    [
      { ref: { type: "ref/prompt", name: "nope" }, argument: { name: "x", value: "" } },
      /unknown prompt "nope"/,
    ],
    [{ ref: chooseRef, argument: { name: "nope", value: "" } }, /unknown argument "nope"/],
    [
      { ref: { type: "ref/prompt", name: "label-document" }, argument: { name: "use_case", value: "" } },
      /unknown argument "use_case"/,
    ],
    [
      { ref: { type: "ref/resource", uri: "kaleidl://nope" }, argument: { name: "id", value: "" } },
      /unknown resource template "kaleidl:\/\/nope"/,
    ],
    [
      { ref: { type: "ref/resource", uri: "kaleidl://conventions" }, argument: { name: "id", value: "" } },
      /unknown resource template/,
    ],
    [
      { ref: { type: "ref/resource", uri: "kaleidl://sequences" }, argument: { name: "id", value: "" } },
      /unknown resource template/,
    ],
    [
      {
        ref: { type: "ref/resource", uri: "kaleidl://conventions/ietf-rfc" },
        argument: { name: "id", value: "" },
      },
      /unknown resource template/,
    ],
    [{ ref: conventionRef, argument: { name: "foo", value: "" } }, /unknown argument "foo"/],
    [
      { ref: { type: "ref/other" }, argument: { name: "id", value: "" } },
      /unknown ref type "ref\/other"/,
    ],
    [{ argument: { name: "id", value: "" } }, /"ref" must be an object/],
    [{ ref: "nope", argument: { name: "id", value: "" } }, /"ref" must be an object/],
    [{ ref: conventionRef }, /"argument" must be an object/],
    [{ ref: conventionRef, argument: "nope" }, /"argument" must be an object/],
    [
      { ref: { name: "choose-profile" }, argument: { name: "use_case", value: "" } },
      /"ref\.type" must be a string/,
    ],
    [
      { ref: { type: "ref/prompt" }, argument: { name: "use_case", value: "" } },
      /"ref\.name" must be a string/,
    ],
    [
      { ref: { type: "ref/resource" }, argument: { name: "id", value: "" } },
      /"ref\.uri" must be a string/,
    ],
    [{ ref: chooseRef, argument: { value: "" } }, /"argument\.name" must be a string/],
    [{ ref: chooseRef, argument: { name: "use_case" } }, /"argument\.value" must be a string/],
    [
      { ref: chooseRef, argument: { name: "use_case", value: 42 } },
      /"argument\.value" must be a string/,
    ],
    [
      { ref: chooseRef, argument: { name: "use_case", value: "" }, context: "nope" },
      /"context" must be an object/,
    ],
    [
      {
        ref: chooseRef,
        argument: { name: "use_case", value: "" },
        context: { arguments: "nope" },
      },
      /"context\.arguments" must be an object/,
    ],
    [
      {
        ref: chooseRef,
        argument: { name: "use_case", value: "" },
        context: { arguments: { profile: 42 } },
      },
      /must be a string/,
    ],
    ["nope", /requires \{ ref, argument \}/],
  ];
  for (const [index, [params, pattern]] of invalidCases.entries()) {
    const response = await client.call(request(30 + index, "completion/complete", params));
    assert.equal(response.error.code, -32602, JSON.stringify(params));
    assert.match(response.error.message, pattern);
  }
  const noParams = await client.call(request(60, "completion/complete"));
  assert.equal(noParams.error.code, -32602);
  assert.match(noParams.error.message, /requires \{ ref, argument \}/);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("2026-07-28 resources and prompts carry resultType, serverInfo, ttlMs and cacheScope", async (t) => {
  const client = startMcp(t);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  const serverInfo = { name: "kaleidl", version: pkg.version };

  const resources = await client.call(modernRequest(1, "resources/list"));
  assert.equal(resources.result.resultType, "complete");
  assert.deepEqual(resources.result.resources, MCP_RESOURCES);
  assert.equal(resources.result.ttlMs, MCP_RESOURCES_LIST_TTL_MS);
  assert.equal(resources.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(resources.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.deepEqual(Object.keys(resources.result).sort(), [
    "_meta",
    "cacheScope",
    "resources",
    "resultType",
    "ttlMs",
  ]);

  const templates = await client.call(modernRequest(2, "resources/templates/list"));
  assert.equal(templates.result.resultType, "complete");
  assert.deepEqual(templates.result.resourceTemplates, MCP_RESOURCE_TEMPLATES);
  assert.equal(templates.result.ttlMs, MCP_RESOURCES_LIST_TTL_MS);
  assert.equal(templates.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(templates.result._meta, { [META_SERVER_INFO]: serverInfo });

  const read = await client.call(
    modernRequest(3, "resources/read", { uri: "kaleidl://conventions/ietf-rfc" }),
  );
  assert.equal(read.result.resultType, "complete");
  assert.equal(read.result.ttlMs, MCP_RESOURCES_READ_TTL_MS);
  assert.equal(read.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(read.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.equal(read.result.contents.length, 1);
  assert.equal(JSON.parse(read.result.contents[0].text).id, "ietf-rfc");
  assert.equal(read.result.contents[0].uri, "kaleidl://conventions/ietf-rfc");
  assert.equal(read.result.contents[0].mimeType, "application/json");

  const prompts = await client.call(modernRequest(4, "prompts/list"));
  assert.equal(prompts.result.resultType, "complete");
  assert.deepEqual(prompts.result.prompts, MCP_PROMPTS);
  assert.equal(prompts.result.ttlMs, MCP_PROMPTS_LIST_TTL_MS);
  assert.equal(prompts.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(prompts.result._meta, { [META_SERVER_INFO]: serverInfo });

  const prompt = await client.call(
    modernRequest(5, "prompts/get", {
      name: "choose-profile",
      arguments: { use_case: "IETF RFC" },
    }),
  );
  assert.equal(prompt.result.resultType, "complete");
  assert.equal(prompt.result.ttlMs, undefined);
  assert.equal(prompt.result.cacheScope, undefined);
  assert.equal(prompt.result.messages[0].role, "user");
  assert.match(prompt.result.messages[0].content.text, /IETF RFC/);
  assert.deepEqual(prompt.result._meta, { [META_SERVER_INFO]: serverInfo });

  // Modern era failures are -32602 too: missing prompt argument and
  // unknown resource.
  const badPrompt = await client.call(
    modernRequest(6, "prompts/get", { name: "validate-profile" }),
  );
  assert.equal(badPrompt.error.code, -32602);
  const badResource = await client.call(
    modernRequest(7, "resources/read", { uri: "kaleidl://conventions/nope" }),
  );
  assert.equal(badResource.error.code, -32602);
  assert.equal(badResource.error.message, "Resource not found");
  assert.deepEqual(badResource.error.data, { uri: "kaleidl://conventions/nope" });

  // The MCP App view resource keeps the modern caching fields and its
  // content item carries the mcp-app MIME type and `_meta.ui` CSP.
  const viewRead = await client.call(
    modernRequest(8, "resources/read", { uri: MCP_APP_RESOURCE_URI }),
  );
  assert.equal(viewRead.result.resultType, "complete");
  assert.equal(viewRead.result.ttlMs, MCP_RESOURCES_READ_TTL_MS);
  assert.equal(viewRead.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(viewRead.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.equal(viewRead.result.contents[0].uri, MCP_APP_RESOURCE_URI);
  assert.equal(viewRead.result.contents[0].mimeType, MCP_APP_MIME_TYPE);
  assert.equal(viewRead.result.contents[0].text, MCP_APP_HTML);
  assert.deepEqual(viewRead.result.contents[0]._meta, MCP_APP_UI_META);

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});

test("2026-07-28 completion/complete carries resultType and serverInfo without caching hints", async (t) => {
  const client = startMcp(t);
  const pkg = readJson(path.join(ROOT, "package.json")) as { version: string };
  const serverInfo = { name: "kaleidl", version: pkg.version };

  // A resource-template completion: resultType "complete", the completion
  // payload and the serverInfo _meta, with no ttlMs/cacheScope (the spec
  // does not mark completion results cacheable).
  const modern = await client.call(
    modernRequest(1, "completion/complete", {
      ref: { type: "ref/resource", uri: "kaleidl://conventions/{id}" },
      argument: { name: "id", value: "i" },
    }),
  );
  assert.equal(modern.result.resultType, "complete");
  assert.deepEqual(modern.result.completion, {
    values: ["ietf-rfc", "ieee-sa"],
    total: 2,
    hasMore: false,
  });
  assert.equal(modern.result.ttlMs, undefined);
  assert.equal(modern.result.cacheScope, undefined);
  assert.deepEqual(modern.result._meta, { [META_SERVER_INFO]: serverInfo });
  assert.deepEqual(Object.keys(modern.result).sort(), ["_meta", "completion", "resultType"]);

  // A prompt-argument completion.
  const modernPrompt = await client.call(
    modernRequest(2, "completion/complete", {
      ref: { type: "ref/prompt", name: "choose-profile" },
      argument: { name: "use_case", value: "iso" },
    }),
  );
  assert.equal(modernPrompt.result.resultType, "complete");
  assert.deepEqual(modernPrompt.result.completion, {
    values: ["iso"],
    total: 1,
    hasMore: false,
  });
  assert.deepEqual(modernPrompt.result._meta, { [META_SERVER_INFO]: serverInfo });

  // A free-text prompt argument completes to an empty value list.
  const modernFreeText = await client.call(
    modernRequest(3, "completion/complete", {
      ref: { type: "ref/prompt", name: "validate-profile" },
      argument: { name: "profile", value: "x" },
    }),
  );
  assert.equal(modernFreeText.result.resultType, "complete");
  assert.deepEqual(modernFreeText.result.completion, {
    values: [],
    total: 0,
    hasMore: false,
  });

  // Modern-era completion failures are -32602: unknown prompt, unknown
  // resource template, unknown argument.
  for (const [index, params] of [
    {
      ref: { type: "ref/prompt", name: "nope" },
      argument: { name: "x", value: "" },
    },
    {
      ref: { type: "ref/resource", uri: "kaleidl://nope" },
      argument: { name: "id", value: "" },
    },
    {
      ref: { type: "ref/prompt", name: "choose-profile" },
      argument: { name: "nope", value: "" },
    },
  ].entries()) {
    const bad = await client.call(modernRequest(4 + index, "completion/complete", params));
    assert.equal(bad.error.code, -32602, JSON.stringify(params));
  }

  // A legacy completion request on the same process keeps the legacy result
  // shape: { completion } with no resultType or _meta.
  const legacy = await client.call(
    request(10, "completion/complete", {
      ref: { type: "ref/resource", uri: "kaleidl://flavors/{id}" },
      argument: { name: "id", value: "iso" },
    }),
  );
  assert.deepEqual(legacy.result, {
    completion: { values: ["iso"], total: 1, hasMore: false },
  });

  assert.equal(client.unread(), 0);
  assert.equal(await client.close(), 0);
  assert.equal(client.stderrText(), "");
});
