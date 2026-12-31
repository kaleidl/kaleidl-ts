/**
 * The MCP server (kaleidl/kaleidl-ts#126, kaleidl/kaleidl-ts#145):
 * `kaleidl mcp` speaks newline-delimited JSON-RPC 2.0 on stdio. These
 * tests spawn the CLI subcommand through child_process, write JSON-RPC
 * lines and assert the responses — initialize, notifications, ping,
 * tools/list (all twelve tools, schemas and annotations), tools/call
 * success and error paths for each tool, plus the protocol errors
 * (unknown method, invalid request, invalid params, parse error).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { loadProfile, profileToLml } from "../src/index.js";
import {
  MCP_CACHE_SCOPE,
  MCP_DISCOVER_TTL_MS,
  MCP_TOOLS,
  MCP_TOOLS_LIST_TTL_MS,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  MODERN_PROTOCOL_VERSION,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "../src/mcp-tools.js";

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

/** The JSON payload of a successful (non-error) tool result. */
function payload(response: any): any {
  assert.equal(response.result.isError, undefined, JSON.stringify(response));
  assert.equal(response.result.content.length, 1);
  assert.equal(response.result.content[0].type, "text");
  return JSON.parse(response.result.content[0].text);
}

/** The text of an `isError: true` tool result. */
function toolErrorText(response: any): string {
  assert.equal(response.result.isError, true, JSON.stringify(response));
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
  assert.deepEqual(init.result.capabilities, { tools: {} });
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
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.annotations, { readOnlyHint: true });
  }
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

  const unknownMethod = await client.call(request(1, "resources/list"));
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
  assert.deepEqual(result.capabilities, { tools: {} });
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
  assert.deepEqual(Object.keys(legacyConvention.result), ["content"]);
  assert.equal(
    legacyConvention.result.content[0].text,
    convention.result.content[0].text,
  );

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
  const resourcesList = await client.call(modernRequest(12, "resources/list"));
  assert.equal(resourcesList.error.code, -32601);
  assert.match(resourcesList.error.message, /Method not found/);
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
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.resultType, undefined);
  assert.equal(init.result._meta, undefined);

  // Legacy ping, tools/list and tools/call keep their exact legacy shapes.
  const ping = await client.call(request(2, "ping"));
  assert.deepEqual(ping, { jsonrpc: "2.0", id: 2, result: {} });
  const listed = await client.call(request(3, "tools/list"));
  assert.deepEqual(Object.keys(listed.result), ["tools"]);
  const called = await client.call(toolCall(4, "list_sequences", {}));
  assert.deepEqual(Object.keys(called.result), ["content"]);

  // The same process serves a 2026-era request without any initialize.
  const discovered = await client.call(modernRequest(5, "server/discover"));
  assert.equal(discovered.result.resultType, "complete");
  assert.deepEqual(discovered.result.supportedVersions, ALL_VERSIONS);

  assert.equal(await client.close(), 0);
});

