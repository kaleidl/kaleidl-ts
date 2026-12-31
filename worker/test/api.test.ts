/**
 * The hosted API worker tests (kaleidl/kaleidl-ts#127): every route
 * through the `fetch` handler with plain Node `Request`/`Response` —
 * no network and no wrangler. The wasm-backed tests load the core
 * package from $KALEIDL_WASM_PKG, else the repo's `wasm/` artifact,
 * else the sibling kaleidl-rs/wasm/pkg; without one they skip and the
 * routing, OpenAPI and error-envelope tests still run.
 *
 * Run from the repository root: `bash worker/test.sh` (or
 * `node --experimental-strip-types --import tsx worker/test/api.test.ts`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import openapi from "../openapi.json" with { type: "json" };
import packageJson from "../../package.json" with { type: "json" };
import { convention, conventions, flavor, flavors, lint } from "../../src/index.js";
import { loadLmlWithBase } from "../../src/node.js";
import {
  createFetch,
  CORS_HEADERS,
  MAX_BODY_BYTES,
  ROUTES,
  type FetchHandler,
} from "../src/app.js";
import {
  createRuntime,
  detectFormat,
  isCompiledSource,
  type WorkerRuntime,
} from "../src/runtime.js";
import { loadWorkerCore, type WasmBindings } from "../src/wasm.js";

const REPO = path.resolve(import.meta.dirname ?? ".", "..", "..");
const VECTORS = path.join(REPO, "vectors");

function wasmPkgDir(): string | null {
  const candidates = [
    process.env.KALEIDL_WASM_PKG,
    path.join(REPO, "wasm"),
    path.resolve(REPO, "..", "kaleidl-rs", "wasm", "pkg"),
  ].filter((dir): dir is string => Boolean(dir));
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, "kaleidl_wasm.js")) &&
      fs.existsSync(path.join(dir, "kaleidl_wasm_bg.wasm"))
    ) {
      return dir;
    }
  }
  return null;
}

const WASM_DIR = wasmPkgDir();
const SKIP = WASM_DIR === null
  ? "no wasm package (build the wasm core into wasm/ or set KALEIDL_WASM_PKG)"
  : false;

let esbuild: any = null;
try {
  esbuild = await import("esbuild");
} catch {
  esbuild = null;
}
const SKIP_BUNDLE = SKIP !== false
  ? SKIP
  : esbuild === null
    ? "esbuild not installed (the root npm ci provides it via tsx)"
    : false;

async function loadBindings(): Promise<{ pkg: any; module: WebAssembly.Module; bytes: Uint8Array }> {
  const dir = WASM_DIR!;
  const pkg = await import(pathToFileURL(path.join(dir, "kaleidl_wasm.js")).href);
  const bytes = fs.readFileSync(path.join(dir, "kaleidl_wasm_bg.wasm"));
  return { pkg, module: new WebAssembly.Module(bytes), bytes };
}

function bindingsOf(pkg: any): WasmBindings {
  return {
    init: pkg.default,
    manifest: pkg.manifest,
    manifest_compiled: pkg.manifest_compiled,
    compile_profile: pkg.compile_profile,
    compile_profile_with_imports: pkg.compile_profile_with_imports,
    lint_document_json: pkg.lint_document_json,
    label_report_json: pkg.label_report_json,
    version: pkg.version,
  };
}

/** A handler over a stub runtime — for the routes and failures the HTTP
 * layer answers without touching the wasm core. */
function stubApp(): FetchHandler {
  return createFetch({
    runtime: () => {
      throw new Error("the stub runtime must not be reached");
    },
    version: packageJson.version,
    openapi,
  });
}

let wasmAppPromise: Promise<FetchHandler> | null = null;
function wasmApp(): Promise<FetchHandler> {
  wasmAppPromise ??= (async () => {
    const { pkg, module } = await loadBindings();
    const core = await loadWorkerCore(bindingsOf(pkg), module);
    const runtime: WorkerRuntime = createRuntime(core);
    return createFetch({ runtime: () => runtime, version: packageJson.version, openapi });
  })();
  return wasmAppPromise;
}

function readJson(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf-8"));
}

const goldenTree = readJson(path.join(VECTORS, "documents", "golden-tree.json"));
const goldenLml = fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.lml"), "utf-8");
const goldenYaml = fs.readFileSync(path.join(VECTORS, "profiles", "iso_iec_label_style.yaml"), "utf-8");
const goldenExpected = readJson(path.join(VECTORS, "expected", "golden-tree-labels.json"));

const DOCUMENT_LINT_TREE = readJson(path.join(VECTORS, "documents", "document-lint-tree.json"));
const DOCUMENT_LINT_EXPECTED = readJson(path.join(VECTORS, "expected", "document-lint.json"));
const LABEL_REPORT_TREE = readJson(path.join(VECTORS, "documents", "label-report-tree.json"));
const LABEL_REPORT_EXPECTED = readJson(path.join(VECTORS, "expected", "label-report.json"));
const ANCHORS_YAML = fs.readFileSync(path.join(VECTORS, "profiles", "anchors_label_style.yaml"), "utf-8");
const ANCHORS_LML = fs.readFileSync(path.join(VECTORS, "profiles", "anchors_label_style.lml"), "utf-8");
const MODULES_DIR = path.join(VECTORS, "profiles", "modules");
const MODULES_BASE_LML = fs.readFileSync(path.join(MODULES_DIR, "base.lml"), "utf-8");
const MODULES_CHILD_LML = fs.readFileSync(path.join(MODULES_DIR, "child.lml"), "utf-8");
const MODULES_FLAT_LML = fs.readFileSync(path.join(MODULES_DIR, "child.flat.lml"), "utf-8");
const MODULES_TREE = readJson(path.join(VECTORS, "documents", "modules-tree.json"));
const MODULES_EXPECTED = readJson(path.join(VECTORS, "expected", "modules-tree-labels.json"));

const FINDINGS_YAML = `schema: mn112/1
instances:
  - name: S
    type: LabelStyle
    properties:
      labellers: [{ref: L}]
      contexts: [{ref: C}]
  - name: L
    type: Labeller
    properties:
      id: l
      context: {ref: C}
  - name: C
    type: LabelContext
    properties: {}
  - name: Dead
    type: Labeller
    properties:
      id: dead
      context: {ref: C}
      template: {ref: T}
  - name: T
    type: LabelTemplate
    properties:
      pattern: "%n"
`;

const UNRESOLVED_YAML = `schema: mn112/1
instances:
  - name: S
    type: LabelStyle
    properties:
      labellers: [{ref: Missing}]
`;

const UNRESOLVED_LML = `LabelStyle "S" {
  labellers = [ ref:(Missing) ]
}
`;

const SAMPLE_SARIF_URL = "https://api.kaleidl.org";

function post(
  fetch: FetchHandler,
  route: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(
    new Request(`${SAMPLE_SARIF_URL}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body),
    }),
  );
}

async function errorOf(res: Response): Promise<{ code: string; message: string }> {
  const body: any = await res.json();
  assert.deepEqual(Object.keys(body), ["error"], "the uniform error envelope");
  assert.deepEqual(Object.keys(body.error).sort(), ["code", "message"]);
  return body.error;
}

function expectCors(res: Response): void {
  for (const [name, value] of Object.entries(CORS_HEADERS)) {
    assert.equal(res.headers.get(name), value, name);
  }
}

// ---------------------------------------------------------------------------
// Routes, CORS, envelope, size cap — no wasm core needed
// ---------------------------------------------------------------------------

test("GET /health reports ok and the package version", async () => {
  const res = await stubApp()(new Request("https://api.kaleidl.org/health"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  expectCors(res);
  assert.deepEqual(await res.json(), { status: "ok", version: packageJson.version });
});

test("GET /openapi.json serves the OpenAPI 3.1 description", async () => {
  const res = await stubApp()(new Request("https://api.kaleidl.org/openapi.json"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  expectCors(res);
  assert.deepEqual(await res.json(), openapi);
  assert.equal(openapi.openapi, "3.1.0");
});

test("the OpenAPI paths mirror the router's routes", () => {
  assert.deepEqual(
    Object.keys(openapi.paths).sort(),
    Object.keys(ROUTES).sort(),
    "every router route is documented, and nothing else",
  );
  const verbs = ["get", "post", "put", "patch", "delete", "head", "options"];
  for (const [route, methods] of Object.entries(ROUTES)) {
    const item = openapi.paths[route] as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(item).filter((key) => verbs.includes(key)).map((key) => key.toUpperCase()).sort(),
      [...methods].sort(),
      `${route} methods`,
    );
    for (const method of methods) {
      const operation = (item as any)[method.toLowerCase()];
      assert.equal(typeof operation.operationId, "string", `${method} ${route} operationId`);
      assert.equal(typeof operation.responses?.["200"], "object", `${method} ${route} 200 response`);
      if (method === "POST") {
        assert.ok(operation.requestBody?.content?.["application/json"]?.schema?.$ref, `${method} ${route} request body`);
        for (const status of ["400", "413"]) {
          assert.ok(operation.responses?.[status], `${method} ${route} declares ${status}`);
        }
      }
      assert.ok(operation.responses?.["405"], `${method} ${route} declares 405`);
    }
  }
});

test("every $ref in worker/openapi.json resolves", () => {
  const refs: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
        if (key === "$ref" && typeof nested === "string") refs.push(nested);
        else walk(nested);
      }
    }
  };
  walk(openapi);
  assert.ok(refs.length > 0);
  for (const ref of refs) {
    assert.ok(ref.startsWith("#/"), `local ref: ${ref}`);
    let current: any = openapi;
    for (const segment of ref.slice(2).split("/")) current = current?.[segment];
    assert.notEqual(current, undefined, `dangling ref ${ref}`);
  }
});

test("OPTIONS answers a CORS preflight with 204", async () => {
  const fetch = stubApp();
  for (const route of ["/label", "/lint", "/health", "/nope"]) {
    const res = await fetch(new Request(`https://api.kaleidl.org${route}`, { method: "OPTIONS" }));
    assert.equal(res.status, 204, route);
    expectCors(res);
    assert.equal(await res.text(), "", route);
  }
});

test("an unknown route answers 404 with the error envelope", async () => {
  const fetch = stubApp();
  for (const [method, route] of [
    ["GET", "/nope"],
    ["POST", "/label/extra"],
    ["GET", "/conventions/ietf-rfc/extra"],
    ["GET", "/conventions/"],
    ["GET", "/flavors/"],
    ["GET", "/conventions/ietf-rfc/lml"],
    ["GET", "/__proto__"],
    ["POST", "/constructor"],
  ]) {
    const res = await fetch(new Request(`https://api.kaleidl.org${route}`, { method }));
    assert.equal(res.status, 404, `${method} ${route}`);
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_NOT_FOUND");
    assert.match(error.message, /no route/);
  }
});

test("an unknown convention or flavor id answers 404 with the error envelope", async () => {
  const fetch = stubApp();
  const cases: [string, RegExp][] = [
    ["/conventions/nope", /no convention with id/],
    ["/conventions/__proto__", /no convention with id/],
    ["/flavors/nope", /no flavor with id/],
    ["/flavors/constructor", /no flavor with id/],
  ];
  for (const [route, message] of cases) {
    const res = await fetch(new Request(`https://api.kaleidl.org${route}`));
    assert.equal(res.status, 404, route);
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_NOT_FOUND");
    assert.match(error.message, message);
  }
});

test("a known route with the wrong method answers 405 with Allow", async () => {
  const fetch = stubApp();
  const cases: [string, string, string][] = [
    ["GET", "/label", "POST"],
    ["GET", "/lint", "POST"],
    ["GET", "/lint-document", "POST"],
    ["GET", "/label-report", "POST"],
    ["GET", "/compile", "POST"],
    ["GET", "/validate", "POST"],
    ["GET", "/sarif", "POST"],
    ["POST", "/health", "GET"],
    ["POST", "/conventions", "GET"],
    ["POST", "/conventions/ietf-rfc", "GET"],
    ["DELETE", "/conventions/ietf-rfc", "GET"],
    ["POST", "/flavors", "GET"],
    ["DELETE", "/flavors/iso", "GET"],
    ["DELETE", "/openapi.json", "GET"],
  ];
  for (const [method, route, allow] of cases) {
    const res = await fetch(new Request(`https://api.kaleidl.org${route}`, { method }));
    assert.equal(res.status, 405, `${method} ${route}`);
    assert.equal(res.headers.get("allow"), allow, `${method} ${route} Allow`);
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_METHOD_NOT_ALLOWED");
  }
});

test("GET /conventions and /flavors serve the built-in catalogues", async () => {
  const fetch = stubApp();
  const convRes = await fetch(new Request("https://api.kaleidl.org/conventions"));
  assert.equal(convRes.status, 200);
  expectCors(convRes);
  const convBody: any = await convRes.json();
  assert.deepEqual(Object.keys(convBody), ["conventions"]);
  assert.deepEqual(
    convBody.conventions,
    conventions().map(({ id, title, description }) => ({ id, title, description })),
  );
  assert.equal(convBody.conventions.length, 7);
  for (const entry of convBody.conventions) {
    assert.deepEqual(Object.keys(entry).sort(), ["description", "id", "title"]);
  }

  const oneRes = await fetch(new Request("https://api.kaleidl.org/conventions/ietf-rfc"));
  assert.equal(oneRes.status, 200);
  expectCors(oneRes);
  const one: any = await oneRes.json();
  assert.deepEqual(one, { ...convention("ietf-rfc") });
  assert.deepEqual(Object.keys(one).sort(), ["description", "id", "lml", "title", "yaml"]);
  assert.equal(one.lml, convention("ietf-rfc")!.lml);
  assert.equal(one.yaml, convention("ietf-rfc")!.yaml);

  const flavRes = await fetch(new Request("https://api.kaleidl.org/flavors"));
  assert.equal(flavRes.status, 200);
  expectCors(flavRes);
  const flavBody: any = await flavRes.json();
  assert.deepEqual(Object.keys(flavBody), ["flavors"]);
  assert.deepEqual(
    flavBody.flavors,
    flavors().map(({ id, title, description }) => ({ id, title, description })),
  );
  assert.equal(flavBody.flavors.length, 36);

  const flavorRes = await fetch(new Request("https://api.kaleidl.org/flavors/iso"));
  assert.equal(flavorRes.status, 200);
  assert.deepEqual(await flavorRes.json(), { ...flavor("iso") });
});

test("a malformed request answers 400 before any profile is read", async () => {
  const fetch = stubApp();
  const bad: Promise<Response>[] = [
    post(fetch, "/label", "{"),
    post(fetch, "/lint", "not json"),
    post(fetch, "/validate", "[]"),
    post(fetch, "/label", { document: goldenTree }),
    post(fetch, "/label", { profile: 42, document: goldenTree }),
    post(fetch, "/label", { profile: goldenLml }),
    post(fetch, "/label", { profile: goldenLml, document: "nope" }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, format: "xml" }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, labels: [] }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, labels: { k: 1 } }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, files: [] }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, files: { "base.lml": 1 } }),
    post(fetch, "/label", { profile: goldenLml, document: goldenTree, files: { "": "x" } }),
    post(fetch, "/label", {
      profile: goldenLml,
      format: "yaml",
      files: { "base.lml": MODULES_BASE_LML },
      document: goldenTree,
    }),
    post(fetch, "/lint", {}),
    post(fetch, "/lint", { profile: goldenLml, files: "nope" }),
    post(fetch, "/lint-document", {}),
    post(fetch, "/lint-document", { document: "nope" }),
    post(fetch, "/lint-document", { document: [] }),
    post(fetch, "/label-report", { profile: goldenLml }),
    post(fetch, "/label-report", { profile: goldenLml, document: "nope" }),
    post(fetch, "/label-report", { profile: goldenLml, document: goldenTree, format: "xml" }),
    post(fetch, "/label-report", { profile: goldenLml, document: goldenTree, labels: { k: 1 } }),
    post(fetch, "/compile", {}),
    post(fetch, "/compile", { profile: goldenLml, files: { "base.lml": null } }),
    post(fetch, "/compile", { profile: goldenLml, files: {}, format: "yaml" }),
    post(fetch, "/validate", { profile: null }),
    post(fetch, "/validate", { profile: goldenLml, format: "yaml", files: {} }),
    post(fetch, "/sarif", { format: "yaml" }),
    post(fetch, "/sarif", { profile: goldenLml, files: [] }),
  ];
  for (const pending of bad) {
    const res = await pending;
    assert.equal(res.status, 400);
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_INVALID_REQUEST", error.message);
    assert.ok(error.message.length > 0);
  }
});

test("a body over 1 MiB answers 413 (Content-Length and streamed)", async () => {
  const fetch = stubApp();
  const huge = JSON.stringify({
    profile: "x".repeat(MAX_BODY_BYTES),
    document: { type: "document" },
  });
  assert.ok(Buffer.byteLength(huge) > MAX_BODY_BYTES);

  const declared = await post(fetch, "/label", huge);
  assert.equal(declared.status, 413);
  expectCors(declared);
  const error = await errorOf(declared);
  assert.equal(error.code, "KALEIDL_PAYLOAD_TOO_LARGE");

  // A streamed body carries no Content-Length: the cap applies while reading.
  const chunk = new Uint8Array(64 * 1024).fill(0x20);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > MAX_BODY_BYTES) {
        controller.close();
        return;
      }
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const request = new Request("https://api.kaleidl.org/label", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: stream,
    duplex: "half",
  } as RequestInit);
  assert.equal(request.headers.get("content-length"), null);
  const streamed = await fetch(request);
  assert.equal(streamed.status, 413);
  expectCors(streamed);
  assert.equal((await errorOf(streamed)).code, "KALEIDL_PAYLOAD_TOO_LARGE");
});

// ---------------------------------------------------------------------------
// The wasm-backed endpoints
// ---------------------------------------------------------------------------

test("detectFormat follows the core's schema-line rule", () => {
  assert.equal(detectFormat(goldenYaml), "yaml");
  assert.equal(detectFormat(goldenLml), "lml");
  assert.equal(detectFormat("\n  schema: mn112/1\ninstances: []\n"), "yaml");
  assert.equal(detectFormat("# schema: in a comment\nLabelStyle \"S\" {\n}\n"), "lml");
});

test("POST /label labels the golden tree identically from LML and YAML", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const lmlRes = await post(fetch, "/label", { profile: goldenLml, document: goldenTree });
  assert.equal(lmlRes.status, 200);
  expectCors(lmlRes);
  const fromLml: any = await lmlRes.json();

  const yamlRes = await post(fetch, "/label", { profile: goldenYaml, format: "yaml", document: goldenTree });
  assert.equal(yamlRes.status, 200);
  const fromYaml: any = await yamlRes.json();
  assert.deepEqual(fromYaml, fromLml);

  const explicitLml = await post(fetch, "/label", { profile: goldenLml, format: "lml", document: goldenTree });
  assert.equal(explicitLml.status, 200);
  assert.deepEqual(await explicitLml.json(), fromLml);

  // The labels match the testsuite's expected map, keyed by element id
  // in document order; each carries assignment, reference and hierarchical
  // (the manifest record's hierarchical path).
  assert.deepEqual(Object.keys(fromLml.labels), Object.keys(goldenExpected));
  assert.deepEqual(Object.keys(fromLml.manifest), Object.keys(goldenExpected));
  for (const [id, expected] of Object.entries(goldenExpected as Record<string, any>)) {
    const label = fromLml.labels[id];
    assert.deepEqual(Object.keys(label).sort(), ["assignment", "hierarchical", "reference"], id);
    assert.equal(label.assignment, expected.assignment, `${id} assignment`);
    assert.equal(label.reference, expected.reference, `${id} reference`);
    assert.equal(label.hierarchical, fromLml.manifest[id].hierarchical, `${id} hierarchical`);
    assert.deepEqual(
      Object.keys(fromLml.manifest[id]).sort(),
      ["anchor", "assignment", "hierarchical", "labeller_id", "position", "reference", "sequence_value"],
      `${id} manifest record`,
    );
  }
  assert.equal(fromLml.labels.scope.assignment, "1");
  assert.equal(fromLml.labels.scope.reference, "Clause 1");
  assert.equal(fromLml.manifest.scope.labeller_id, "clause_labeller");
});

test("POST /label applies a host label catalog and accepts a bare root element", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const profile = fs.readFileSync(path.join(VECTORS, "profiles", "vocab-label-style.yaml"), "utf-8");
  const tree = readJson(path.join(VECTORS, "documents", "vocab-tree.json"));
  const catalog = readJson(path.join(VECTORS, "documents", "labels-fr.json"));
  const expected = readJson(path.join(VECTORS, "expected", "vocab-tree-labels-fr.json"));

  const res = await post(fetch, "/label", { profile, format: "yaml", document: tree, labels: catalog });
  assert.equal(res.status, 200);
  const body: any = await res.json();
  assert.deepEqual(Object.keys(body.labels), Object.keys(expected));
  for (const [id, want] of Object.entries(expected as Record<string, any>)) {
    assert.equal(body.labels[id].assignment, want.assignment, id);
    assert.equal(body.labels[id].reference, want.reference, id);
  }

  // A bare element (no `{ root }` wrapper) labels the same.
  const bare = await post(fetch, "/label", { profile, document: { type: "document", id: "root", children: [] } });
  assert.equal(bare.status, 200);
  assert.deepEqual(await bare.json(), { labels: {}, manifest: {} });
});

test("POST /label reports profile, format and document failures with the envelope", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const cases: [Record<string, unknown>, string, RegExp][] = [
    [{ profile: "not a profile", document: goldenTree }, "KALEIDL_PARSE_ERROR", /Parse failed/],
    [{ profile: "LabelStyle \"Bad\" {", document: goldenTree }, "KALEIDL_PARSE_ERROR", /Parse failed/],
    [{ profile: UNRESOLVED_YAML, document: goldenTree }, "KALEIDL_RESOLUTION_ERROR", /undefined instance/],
    [{ profile: UNRESOLVED_LML, document: goldenTree }, "KALEIDL_RESOLUTION_ERROR", /undefined instance/],
    [{ profile: goldenYaml, format: "lml", document: goldenTree }, "KALEIDL_PARSE_ERROR", /YAML realization/],
    [{ profile: goldenLml, format: "yaml", document: goldenTree }, "KALEIDL_PARSE_ERROR", /not a YAML realization/],
    [{ profile: goldenLml, document: { id: "x" } }, "KALEIDL_PARSE_ERROR", /document element is a JSON object with a type/],
    [{ profile: goldenLml, document: { root: { type: "document", children: [{ id: "x" }] } } }, "KALEIDL_PARSE_ERROR", /document\.children\[0\]/],
    [{ profile: goldenLml, document: { type: "document", children: "nope" } }, "KALEIDL_PARSE_ERROR", /children/],
  ];
  for (const [body, code, message] of cases) {
    const res = await post(fetch, "/label", body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, code, error.message);
    assert.match(error.message, message);
  }
});

test("a compiled profile envelope labels, lints and validates like its source", { skip: SKIP }, async () => {
  const { pkg, module } = await loadBindings();
  const core = await loadWorkerCore(bindingsOf(pkg), module);
  const compiled = core.compileProfile(goldenYaml);
  assert.equal(isCompiledSource(compiled), true);
  assert.equal(isCompiledSource(goldenYaml), false);
  assert.equal(isCompiledSource(goldenLml), false);

  const fetch = await wasmApp();
  const validate = await post(fetch, "/validate", { profile: compiled });
  assert.equal(validate.status, 200);
  assert.deepEqual(await validate.json(), { valid: true, instances: 92 });

  const expected: any = await (
    await post(fetch, "/label", { profile: goldenLml, document: goldenTree })
  ).json();
  // The compact envelope, and a pretty-printed one (re-emitted canonically).
  for (const envelope of [compiled, JSON.stringify(JSON.parse(compiled), null, 2)]) {
    const res = await post(fetch, "/label", { profile: envelope, document: goldenTree });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), expected);
  }

  const lint = await post(fetch, "/lint", { profile: compiled });
  assert.equal(lint.status, 200);
  assert.deepEqual(await lint.json(), { findings: [] });

  const withFormat = await post(fetch, "/validate", { profile: compiled, format: "yaml" });
  assert.equal(withFormat.status, 200);
  assert.equal((await withFormat.json()).error.code, "KALEIDL_PARSE_ERROR");

  const broken = await post(fetch, "/validate", {
    profile: JSON.stringify({ schema: "kaleidl-profile-compiled/1", instances: "nope" }),
  });
  assert.equal(broken.status, 200);
  assert.equal((await broken.json()).error.code, "KALEIDL_PARSE_ERROR");
});

test("POST /lint returns the profile's findings in the core order", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const clean = await post(fetch, "/lint", { profile: goldenYaml, format: "yaml" });
  assert.equal(clean.status, 200);
  expectCors(clean);
  assert.deepEqual(await clean.json(), { findings: [] });

  const computed = await post(fetch, "/lint", { profile: FINDINGS_YAML });
  assert.equal(computed.status, 200);
  const body: any = await computed.json();
  assert.deepEqual(
    body.findings.map((f: any) => [f.code, f.severity, f.instance]),
    [
      ["labeller_without_template", "error", "L"],
      ["unreachable_instance", "warning", "Dead"],
      ["unreachable_instance", "warning", "T"],
    ],
  );
  for (const finding of body.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ["code", "instance", "message", "severity"]);
    assert.ok(finding.message.length > 0);
  }

  const invalid = await post(fetch, "/lint", { profile: "not a profile" });
  assert.equal(invalid.status, 400);
  const error = await errorOf(invalid);
  assert.equal(error.code, "KALEIDL_PARSE_ERROR");

  const unresolved = await post(fetch, "/lint", { profile: UNRESOLVED_YAML, format: "yaml" });
  assert.equal(unresolved.status, 400);
  assert.equal((await errorOf(unresolved)).code, "KALEIDL_RESOLUTION_ERROR");
});

test("POST /validate reports validity, instance count and the error record", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  for (const body of [
    { profile: goldenYaml, format: "yaml" },
    { profile: goldenLml },
    { profile: goldenLml, format: "lml" },
  ]) {
    const res = await post(fetch, "/validate", body);
    assert.equal(res.status, 200);
    expectCors(res);
    assert.deepEqual(await res.json(), { valid: true, instances: 92 });
  }

  const parseFailure = await post(fetch, "/validate", { profile: "not a profile" });
  assert.equal(parseFailure.status, 200);
  const parseBody: any = await parseFailure.json();
  assert.equal(parseBody.valid, false);
  assert.equal(parseBody.instances, undefined);
  assert.equal(parseBody.error.code, "KALEIDL_PARSE_ERROR");
  assert.match(parseBody.error.message, /Parse failed/);

  const resolutionFailure = await post(fetch, "/validate", { profile: UNRESOLVED_LML });
  assert.equal(resolutionFailure.status, 200);
  const resolutionBody: any = await resolutionFailure.json();
  assert.equal(resolutionBody.valid, false);
  assert.equal(resolutionBody.error.code, "KALEIDL_RESOLUTION_ERROR");

  const formatFailure = await post(fetch, "/validate", { profile: goldenYaml, format: "lml" });
  assert.equal(formatFailure.status, 200);
  assert.equal((await formatFailure.json()).error.code, "KALEIDL_PARSE_ERROR");
});

test("POST /sarif returns a SARIF 2.1.0 log of the lint findings", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const clean = await post(fetch, "/sarif", { profile: goldenYaml });
  assert.equal(clean.status, 200);
  assert.equal(clean.headers.get("content-type"), "application/sarif+json");
  expectCors(clean);
  const cleanLog: any = await clean.json();
  assert.equal(cleanLog.version, "2.1.0");
  assert.equal(cleanLog.$schema, "https://json.schemastore.org/sarif-2.1.0.json");
  assert.equal(cleanLog.runs.length, 1);
  assert.equal(cleanLog.runs[0].tool.driver.name, "precono");
  assert.deepEqual(cleanLog.runs[0].results, []);

  const computed = await post(fetch, "/sarif", { profile: FINDINGS_YAML });
  assert.equal(computed.status, 200);
  assert.equal(computed.headers.get("content-type"), "application/sarif+json");
  const log: any = await computed.json();
  assert.equal(log.version, "2.1.0");
  const results = log.runs[0].results;
  assert.equal(results.length, 3);
  assert.deepEqual(
    results.map((r: any) => [r.ruleId, r.level]),
    [
      ["KALEIDL_LABELLER_WITHOUT_TEMPLATE", "error"],
      ["KALEIDL_UNREACHABLE_INSTANCE", "warning"],
      ["KALEIDL_UNREACHABLE_INSTANCE", "warning"],
    ],
  );
  const ruleIds = log.runs[0].tool.driver.rules.map((r: any) => r.id);
  assert.deepEqual(ruleIds, ["KALEIDL_LABELLER_WITHOUT_TEMPLATE", "KALEIDL_UNREACHABLE_INSTANCE"]);

  const invalid = await post(fetch, "/sarif", { profile: UNRESOLVED_YAML, format: "yaml" });
  assert.equal(invalid.status, 400);
  assert.match(invalid.headers.get("content-type") ?? "", /^application\/json/);
  assert.equal((await errorOf(invalid)).code, "KALEIDL_RESOLUTION_ERROR");
});

test("POST /lint-document returns the document lint findings in the core order", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const res = await post(fetch, "/lint-document", { document: DOCUMENT_LINT_TREE });
  assert.equal(res.status, 200);
  expectCors(res);
  const body: any = await res.json();
  assert.deepEqual(Object.keys(body), ["findings"]);
  assert.deepEqual(body.findings, DOCUMENT_LINT_EXPECTED);
  for (const finding of body.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ["code", "element", "message", "severity"]);
  }

  // A bare root element (no `{ root }` wrapper) lints the same.
  const bare = await post(fetch, "/lint-document", { document: DOCUMENT_LINT_TREE.root });
  assert.equal(bare.status, 200);
  assert.deepEqual(await bare.json(), body);

  const clean = await post(fetch, "/lint-document", { document: goldenTree });
  assert.equal(clean.status, 200);
  assert.deepEqual(await clean.json(), { findings: [] });

  // A malformed document is a parse error envelope.
  const malformed = await post(fetch, "/lint-document", { document: { id: "x" } });
  assert.equal(malformed.status, 400);
  assert.equal((await errorOf(malformed)).code, "KALEIDL_PARSE_ERROR");
  const nested = await post(fetch, "/lint-document", {
    document: { root: { type: "document", children: [{ id: "x" }] } },
  });
  assert.equal(nested.status, 400);
  const nestedError = await errorOf(nested);
  assert.equal(nestedError.code, "KALEIDL_PARSE_ERROR");
  assert.match(nestedError.message, /document\.children\[0\]/);
});

test("POST /label-report returns the label-report shape and errors", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const res = await post(fetch, "/label-report", {
    profile: ANCHORS_YAML,
    format: "yaml",
    document: LABEL_REPORT_TREE,
  });
  assert.equal(res.status, 200);
  expectCors(res);
  const body: any = await res.json();
  assert.deepEqual(body, LABEL_REPORT_EXPECTED);
  assert.deepEqual(Object.keys(body).sort(), ["anchors", "errors", "labels"]);
  assert.deepEqual(
    body.errors.map((error: any) => [error.element, error.code]),
    [
      ["r_no_target", "KALEIDL_RESOLUTION_ERROR"],
      ["r_dangling", "KALEIDL_RESOLUTION_ERROR"],
    ],
  );
  for (const error of body.errors) {
    assert.deepEqual(Object.keys(error).sort(), ["code", "element", "message"]);
  }

  const fromLml = await post(fetch, "/label-report", { profile: ANCHORS_LML, document: LABEL_REPORT_TREE });
  assert.equal(fromLml.status, 200);
  assert.deepEqual(await fromLml.json(), LABEL_REPORT_EXPECTED);

  // Per-element labeling errors stay in the 200 report; a malformed
  // document or profile is an error envelope.
  const badDoc = await post(fetch, "/label-report", { profile: ANCHORS_YAML, document: { id: "x" } });
  assert.equal(badDoc.status, 400);
  assert.equal((await errorOf(badDoc)).code, "KALEIDL_PARSE_ERROR");
  const badProfile = await post(fetch, "/label-report", { profile: "not a profile", document: LABEL_REPORT_TREE });
  assert.equal(badProfile.status, 400);
  assert.equal((await errorOf(badProfile)).code, "KALEIDL_PARSE_ERROR");
  const unresolved = await post(fetch, "/label-report", { profile: UNRESOLVED_YAML, document: LABEL_REPORT_TREE });
  assert.equal(unresolved.status, 400);
  assert.equal((await errorOf(unresolved)).code, "KALEIDL_RESOLUTION_ERROR");

  // A host label catalog passes through, as for /label.
  const vocabProfile = fs.readFileSync(path.join(VECTORS, "profiles", "vocab-label-style.yaml"), "utf-8");
  const vocabTree = readJson(path.join(VECTORS, "documents", "vocab-tree.json"));
  const catalog = readJson(path.join(VECTORS, "documents", "labels-fr.json"));
  const vocabExpected = readJson(path.join(VECTORS, "expected", "vocab-tree-labels-fr.json"));
  const vocabRes = await post(fetch, "/label-report", {
    profile: vocabProfile,
    format: "yaml",
    document: vocabTree,
    labels: catalog,
  });
  assert.equal(vocabRes.status, 200);
  const vocabReport: any = await vocabRes.json();
  assert.deepEqual(vocabReport.labels, vocabExpected);
  assert.deepEqual(vocabReport.errors, []);
});

test("POST /compile returns the compiled-profile envelope", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const res = await post(fetch, "/compile", { profile: goldenLml });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  expectCors(res);
  const text = await res.text();
  assert.equal(isCompiledSource(text), true);
  const compiled = JSON.parse(text);
  assert.equal(compiled.schema, "kaleidl-profile-compiled/1");

  // The envelope labels, lints and validates like its source.
  const labeled = await post(fetch, "/label", { profile: text, document: goldenTree });
  assert.equal(labeled.status, 200);
  const fromSource = await post(fetch, "/label", { profile: goldenLml, document: goldenTree });
  assert.deepEqual(await labeled.json(), await fromSource.json());
  const lint = await post(fetch, "/lint", { profile: text });
  assert.equal(lint.status, 200);
  assert.deepEqual(await lint.json(), { findings: [] });

  // The YAML realization compiles to the same envelope; compiling an
  // already-compiled envelope re-emits it.
  const fromYaml = await post(fetch, "/compile", { profile: goldenYaml, format: "yaml" });
  assert.equal(fromYaml.status, 200);
  assert.equal(await fromYaml.text(), text);
  const again = await post(fetch, "/compile", { profile: text });
  assert.equal(again.status, 200);
  assert.equal(await again.text(), text);

  const invalid = await post(fetch, "/compile", { profile: "not a profile" });
  assert.equal(invalid.status, 400);
  assert.equal((await errorOf(invalid)).code, "KALEIDL_PARSE_ERROR");
  const unresolved = await post(fetch, "/compile", { profile: UNRESOLVED_YAML });
  assert.equal(unresolved.status, 400);
  assert.equal((await errorOf(unresolved)).code, "KALEIDL_RESOLUTION_ERROR");
  const withFormat = await post(fetch, "/compile", { profile: text, format: "lml" });
  assert.equal(withFormat.status, 400);
  assert.equal((await errorOf(withFormat)).code, "KALEIDL_PARSE_ERROR");
});

test("profile-bearing routes compile in-memory LML modules given `files`", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const files = { "base.lml": MODULES_BASE_LML };

  // /compile: child.lml importing base.lml equals the flat twin.
  const compiledRes = await post(fetch, "/compile", { profile: MODULES_CHILD_LML, files });
  assert.equal(compiledRes.status, 200);
  assert.equal(compiledRes.headers.get("content-type"), "application/json");
  expectCors(compiledRes);
  const compiledText = await compiledRes.text();
  assert.equal(isCompiledSource(compiledText), true);
  const flatRes = await post(fetch, "/compile", { profile: MODULES_FLAT_LML });
  assert.equal(flatRes.status, 200);
  assert.equal(compiledText, await flatRes.text());

  // /label
  const labeled = await post(fetch, "/label", {
    profile: MODULES_CHILD_LML,
    files,
    document: MODULES_TREE,
  });
  assert.equal(labeled.status, 200);
  const labelBody: any = await labeled.json();
  assert.deepEqual(Object.keys(labelBody.labels), Object.keys(MODULES_EXPECTED));
  for (const [id, expected] of Object.entries(MODULES_EXPECTED as Record<string, any>)) {
    assert.equal(labelBody.labels[id].assignment, expected.assignment, id);
    assert.equal(labelBody.labels[id].reference, expected.reference, id);
  }

  // /validate
  const validateRes = await post(fetch, "/validate", { profile: MODULES_CHILD_LML, files });
  assert.equal(validateRes.status, 200);
  const validateBody: any = await validateRes.json();
  assert.equal(validateBody.valid, true);
  assert.equal(validateBody.instances, JSON.parse(compiledText).instances.length);

  // /lint and /sarif hydrate the compiled envelope with the pure loader.
  const pure = await loadLmlWithBase(MODULES_CHILD_LML, MODULES_DIR);
  const expectedFindings = lint(pure);
  const lintRes = await post(fetch, "/lint", { profile: MODULES_CHILD_LML, files });
  assert.equal(lintRes.status, 200);
  assert.deepEqual(await lintRes.json(), { findings: expectedFindings });
  const sarifRes = await post(fetch, "/sarif", { profile: MODULES_CHILD_LML, files });
  assert.equal(sarifRes.status, 200);
  assert.equal(sarifRes.headers.get("content-type"), "application/sarif+json");
  assert.equal((await sarifRes.json()).runs[0].results.length, expectedFindings.length);

  // /label-report
  const reportRes = await post(fetch, "/label-report", {
    profile: MODULES_CHILD_LML,
    files,
    document: MODULES_TREE,
  });
  assert.equal(reportRes.status, 200);
  const report: any = await reportRes.json();
  assert.deepEqual(report.labels, MODULES_EXPECTED);
  assert.deepEqual(report.anchors, {});
  assert.deepEqual(report.errors, []);

  // A missing imported module is a parse error envelope.
  const missing = await post(fetch, "/compile", { profile: MODULES_CHILD_LML, files: {} });
  assert.equal(missing.status, 400);
  const missingError = await errorOf(missing);
  assert.equal(missingError.code, "KALEIDL_PARSE_ERROR");
  assert.match(missingError.message, /base\.lml/);

  // format: "yaml" with files is a 400 invalid request on every
  // profile-bearing route.
  for (const route of ["/label", "/lint", "/validate", "/sarif", "/label-report", "/compile"]) {
    const res = await post(fetch, route, {
      profile: MODULES_CHILD_LML,
      format: "yaml",
      files,
      document: MODULES_TREE,
    });
    assert.equal(res.status, 400, route);
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_INVALID_REQUEST", route);
  }
});

test("a body at exactly the 1 MiB cap is accepted (not 413)", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const pad = MAX_BODY_BYTES - JSON.stringify({ profile: "", document: { type: "document" } }).length;
  const body = JSON.stringify({ profile: " ".repeat(pad), document: { type: "document" } });
  assert.equal(Buffer.byteLength(body), MAX_BODY_BYTES);
  const res = await post(fetch, "/label", body);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { labels: {}, manifest: {} });
});

test("the runtime initializes from a WebAssembly.Module (the CompiledWasm path)", { skip: SKIP }, async () => {
  const { pkg, module, bytes } = await loadBindings();
  const fromModule = createRuntime(await loadWorkerCore(bindingsOf(pkg), module));
  const result = fromModule.label({ profile: goldenLml, document: goldenTree });
  assert.equal(result.labels.scope.assignment, "1");
  // The initializer accepts raw bytes too (the bindings' InitInput).
  const fromBytes = createRuntime(await loadWorkerCore(bindingsOf(pkg), bytes));
  assert.deepEqual(fromBytes.label({ profile: goldenYaml, document: goldenTree }), result);
});

test("the Worker entry bundles without Node built-ins and answers through fetch", { skip: SKIP_BUNDLE }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kaleidl-worker-"));
  // Wrangler's CompiledWasm rule hands the Worker a WebAssembly.Module;
  // the plugin reproduces that for the bundle test (Node cannot import
  // a .wasm file as a module). The wasm package may live outside the
  // repo's wasm/ directory (KALEIDL_WASM_PKG), so both wasm imports
  // resolve to it explicitly.
  const wasmPackage = {
    name: "wasm-package",
    setup(build: any) {
      build.onResolve({ filter: /^\.\.\/\.\.\/wasm\/kaleidl_wasm\.js$/ }, () => ({
        path: path.join(WASM_DIR!, "kaleidl_wasm.js"),
      }));
      build.onResolve({ filter: /\.wasm$/ }, () => ({
        path: path.join(WASM_DIR!, "kaleidl_wasm_bg.wasm"),
      }));
      build.onLoad({ filter: /\.wasm$/ }, async (args: any) => {
        const bytes = await fs.promises.readFile(args.path);
        return {
          contents:
            `const binary = atob(${JSON.stringify(bytes.toString("base64"))});\n` +
            "const bytes = new Uint8Array(binary.length);\n" +
            "for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);\n" +
            "export default new WebAssembly.Module(bytes);\n",
          loader: "js",
        };
      });
    },
  };
  try {
    const outfile = path.join(tmp, "worker.mjs");
    const result = await esbuild.build({
      entryPoints: [path.join(REPO, "worker", "src", "index.ts")],
      outfile,
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd", "worker", "browser", "import", "default"],
      mainFields: ["browser", "module", "main"],
      plugins: [wasmPackage],
      alias: {
        rhoella: path.join(REPO, "node_modules", "rhoella", "dist", "browser", "rhoella.js"),
        precono: path.join(REPO, "worker", "src", "precono.ts"),
      },
      logLevel: "silent",
      write: true,
    });
    assert.deepEqual(
      result.errors.map((e: any) => e.text),
      [],
      "the Worker entry bundles",
    );
    const source = fs.readFileSync(outfile, "utf-8");
    assert.ok(!/from\s*["']node:/.test(source), "the Worker bundle imports no node: modules");
    assert.ok(!/require\(\s*["']node:/.test(source), "the Worker bundle requires no node: modules");

    const worker = await import(pathToFileURL(outfile).href);
    assert.equal(typeof worker.fetch, "function");
    assert.equal(typeof worker.default?.fetch, "function");

    const health = await worker.default.fetch(new Request("https://api.kaleidl.org/health"));
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", version: packageJson.version });

    const label = await post(worker.fetch, "/label", { profile: goldenLml, document: goldenTree });
    assert.equal(label.status, 200);
    const body: any = await label.json();
    assert.equal(body.labels.scope.assignment, "1");
    assert.equal(body.labels.scope.reference, "Clause 1");

    const conventionsRes = await worker.default.fetch(new Request("https://api.kaleidl.org/conventions"));
    assert.equal(conventionsRes.status, 200);
    assert.equal((await conventionsRes.json()).conventions.length, 7);

    const lintDoc = await post(worker.fetch, "/lint-document", { document: DOCUMENT_LINT_TREE });
    assert.equal(lintDoc.status, 200);
    assert.deepEqual((await lintDoc.json()).findings, DOCUMENT_LINT_EXPECTED);

    const report = await post(worker.fetch, "/label-report", {
      profile: ANCHORS_YAML,
      document: LABEL_REPORT_TREE,
    });
    assert.equal(report.status, 200);
    assert.deepEqual(await report.json(), LABEL_REPORT_EXPECTED);

    const compiled = await post(worker.default.fetch, "/compile", { profile: MODULES_CHILD_LML, files: { "base.lml": MODULES_BASE_LML } });
    assert.equal(compiled.status, 200);
    assert.equal(isCompiledSource(await compiled.text()), true);

    const sarif = await post(worker.default.fetch, "/sarif", { profile: FINDINGS_YAML });
    assert.equal(sarif.status, 200);
    assert.equal(sarif.headers.get("content-type"), "application/sarif+json");
    assert.equal((await sarif.json()).runs[0].results.length, 3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
