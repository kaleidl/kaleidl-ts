/**
 * The MCP server (kaleidl/kaleidl-ts#126): `kaleidl mcp` speaks
 * newline-delimited JSON-RPC 2.0 on stdio. These tests spawn the CLI
 * subcommand through child_process, write JSON-RPC lines and assert the
 * responses — initialize, notifications, ping, tools/list (all six
 * tools, schemas and annotations), tools/call success and error paths
 * for each tool, plus the protocol errors (unknown method, invalid
 * request, invalid params, parse error).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { loadProfile, profileToLml } from "../src/index.js";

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

test("tools/list advertises the six tools with schemas and annotations", async (t) => {
  const client = startMcp(t);
  const response = await client.call(request(1, "tools/list"));
  const tools = response.result.tools as any[];
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      "validate_profile",
      "lint_profile",
      "label_document",
      "format_lml",
      "list_sequences",
      "explain_label",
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
