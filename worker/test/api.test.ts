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
import serverJson from "../../server.json" with { type: "json" };
import { convention, conventions, flavor, flavors, lint } from "../../src/index.js";
import {
  MCP_APP_EXTENSION,
  MCP_APP_MIME_TYPE,
  MCP_APP_RESOURCE_URI,
  MCP_APP_UI_META,
  MCP_CACHE_SCOPE,
  MCP_DISCOVER_TTL_MS,
  MCP_PROMPTS,
  MCP_PROMPTS_LIST_TTL_MS,
  MCP_RESOURCES,
  MCP_RESOURCES_LIST_TTL_MS,
  MCP_RESOURCES_READ_TTL_MS,
  MCP_RESOURCE_TEMPLATES,
  MCP_TOOLS,
  MCP_TOOLS_LIST_TTL_MS,
  META_SERVER_INFO,
} from "../../src/mcp-tools.js";
import { MCP_APP_HTML } from "../../src/mcp-app-html.js";
import { validateJsonSchema } from "../../test/support/json-schema.js";
import { loadLmlWithBase } from "../../src/node.js";
import {
  createFetch,
  CORS_HEADERS,
  MAX_BODY_BYTES,
  ROUTES,
  type FetchHandler,
} from "../src/app.js";
import {
  MCP_HTTP_ASSUMED_PROTOCOL_VERSION,
  MCP_HTTP_DEFAULT_PROTOCOL_VERSION,
  MCP_HTTP_MODERN_PROTOCOL_VERSIONS,
  MCP_HTTP_PROTOCOL_VERSIONS,
  MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS,
  decodeMcpHeaderValue,
  isModernProtocolVersion,
  isProtocolVersionString,
} from "../src/mcp.js";
import {
  MCP_SERVER_CARD_CACHE_CONTROL,
  MCP_SERVER_CARD_CORS_HEADERS,
  MCP_SERVER_CARD_DESCRIPTION,
  MCP_SERVER_CARD_ICONS,
  MCP_SERVER_CARD_MIME_TYPE,
  MCP_SERVER_CARD_NAME,
  MCP_SERVER_CARD_REMOTE_URL,
  MCP_SERVER_CARD_SCHEMA,
  MCP_SERVER_CARD_TITLE,
  MCP_SERVER_CARD_WEBSITE_URL,
  ifNoneMatchMatches,
  serverCard,
  serverCardEtag,
  serverCardJson,
} from "../src/server-card.js";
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

test("GET /openapi.json serves the OpenAPI 3.2 description", async () => {
  const res = await stubApp()(new Request("https://api.kaleidl.org/openapi.json"));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  expectCors(res);
  assert.deepEqual(await res.json(), openapi);
  assert.equal(openapi.openapi, "3.2.1");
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
  for (const route of ["/label", "/lint", "/health", "/mcp", "/mcp/server-card", "/nope"]) {
    const res = await fetch(new Request(`https://api.kaleidl.org${route}`, { method: "OPTIONS" }));
    assert.equal(res.status, 204, route);
    expectCors(res);
    assert.equal(await res.text(), "", route);
  }
  for (const header of ["mcp-protocol-version", "mcp-method", "mcp-name", "if-none-match"]) {
    assert.match(CORS_HEADERS["Access-Control-Allow-Headers"], new RegExp(header));
  }
});

// ---------------------------------------------------------------------------
// The MCP Server Card (GET /mcp/server-card, SEP-2127)
// ---------------------------------------------------------------------------

test("GET /mcp/server-card serves the SEP-2127 Server Card", async () => {
  const fetch = stubApp();
  const res = await fetch(new Request("https://api.kaleidl.org/mcp/server-card"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/mcp-server-card+json");
  assert.equal(res.headers.get("content-type"), MCP_SERVER_CARD_MIME_TYPE);
  // The Server Card CORS block (SEP-2127), cache lifetime and strong ETag.
  assert.deepEqual(MCP_SERVER_CARD_CORS_HEADERS, {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
  });
  for (const [name, value] of Object.entries(MCP_SERVER_CARD_CORS_HEADERS)) {
    assert.equal(res.headers.get(name), value, name);
  }
  assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(MCP_SERVER_CARD_CACHE_CONTROL, "public, max-age=3600");
  const etag = res.headers.get("etag");
  assert.ok(etag !== null, "ETag header");
  assert.match(etag!, /^"[0-9a-f]{64}"$/, "strong ETag (quoted SHA-256, no W/ prefix)");
  assert.equal(etag, await serverCardEtag(serverCardJson(packageJson.version)));

  // The body is the deterministic Server Card document.
  const text = await res.text();
  assert.equal(text, serverCardJson(packageJson.version));
  const card: any = JSON.parse(text);
  assert.deepEqual(Object.keys(card), [
    "$schema",
    "name",
    "version",
    "title",
    "description",
    "websiteUrl",
    "icons",
    "repository",
    "remotes",
  ]);
  assert.equal(
    card.$schema,
    "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  );
  assert.equal(card.$schema, MCP_SERVER_CARD_SCHEMA);
  assert.equal(card.name, "io.github.kaleidl/kaleidl");
  assert.equal(card.name, MCP_SERVER_CARD_NAME);
  assert.match(card.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/, "the schema's name pattern");
  assert.equal(card.version, packageJson.version);
  assert.equal(card.title, "Kaleidl");
  assert.equal(card.title, MCP_SERVER_CARD_TITLE);
  assert.equal(
    card.description,
    "Validate, lint, label and explain MN 112 (LADL) profiles and document trees.",
  );
  assert.equal(card.description, MCP_SERVER_CARD_DESCRIPTION);
  assert.ok(card.description.length <= 100, "the schema's description maxLength");
  assert.equal(card.websiteUrl, "https://www.kaleidl.org");
  assert.equal(card.websiteUrl, MCP_SERVER_CARD_WEBSITE_URL);
  assert.deepEqual(card.icons, [
    {
      src: "https://www.kaleidl.org/favicon.svg",
      sizes: ["any"],
      mimeType: "image/svg+xml",
    },
  ]);
  assert.deepEqual(card.icons, MCP_SERVER_CARD_ICONS);
  assert.deepEqual(card.repository, {
    url: "https://github.com/kaleidl/kaleidl-ts",
    source: "github",
    id: "1474170620",
  });
  assert.deepEqual(card.remotes, [
    {
      type: "streamable-http",
      url: "https://api.kaleidl.org/mcp",
      supportedProtocolVersions: [...MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS],
    },
  ]);
  assert.equal(card.remotes[0].url, MCP_SERVER_CARD_REMOTE_URL);
  assert.deepEqual(card, serverCard(packageJson.version));
});

test("the Server Card agrees with server.json, /health and POST /mcp server/discover", async () => {
  const fetch = stubApp();
  const card = await (
    await fetch(new Request("https://api.kaleidl.org/mcp/server-card"))
  ).json();

  // server.json (the MCP Registry manifest): the same identity and
  // descriptive fields, plus the hosted remote's URL.
  assert.equal(card.name, serverJson.name);
  assert.equal(card.name, packageJson.mcpName);
  assert.equal(card.version, serverJson.version);
  assert.equal(card.title, serverJson.title);
  assert.equal(card.description, serverJson.description);
  assert.equal(card.websiteUrl, serverJson.websiteUrl);
  assert.deepEqual(card.repository, serverJson.repository);
  assert.deepEqual(serverJson.remotes, [
    { type: "streamable-http", url: card.remotes[0].url },
  ]);

  // /health reports the same package version.
  const health: any = await (await fetch(new Request("https://api.kaleidl.org/health"))).json();
  assert.equal(card.version, health.version);

  // server/discover reports the same version, a serverInfo.name that is
  // the card name's server segment, the same supported versions and the
  // MCP Apps extension capability.
  const discover = await modernPost(fetch, modernRpc(1, "server/discover"));
  assert.equal(discover.status, 200);
  const result = (await rpcBody(discover)).result;
  assert.deepEqual(result.supportedVersions, card.remotes[0].supportedProtocolVersions);
  assert.deepEqual(result.supportedVersions, [...MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS]);
  assert.deepEqual(result.supportedVersions, [
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
  ]);
  const info = result._meta[META_SERVER_INFO];
  assert.equal(info.name, "kaleidl");
  assert.equal(info.name, card.name.split("/")[1]);
  assert.equal(info.version, card.version);
  assert.deepEqual(result.capabilities.extensions, { [MCP_APP_EXTENSION]: {} });
  assert.deepEqual(result.capabilities.extensions["io.modelcontextprotocol/ui"], {});

  // The legacy initialize handshake advertises the same extension and
  // serverInfo.
  const init = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(2, "initialize", { protocolVersion: "2025-11-25" })),
  );
  assert.deepEqual(init.result.capabilities.extensions, { [MCP_APP_EXTENSION]: {} });
  assert.equal(init.result.serverInfo.version, card.version);

  // The OpenAPI description documents the route and its media type.
  const path = openapi.paths["/mcp/server-card"] as any;
  assert.ok(path?.get, "openapi declares GET /mcp/server-card");
  assert.ok(path.get.responses["200"].content["application/mcp-server-card+json"]);
  assert.ok(path.get.responses["304"]);
});

test("GET /mcp/server-card honors If-None-Match with 304 and no body", async () => {
  const fetch = stubApp();
  const first = await fetch(new Request("https://api.kaleidl.org/mcp/server-card"));
  const etag = first.headers.get("etag")!;
  assert.ok(etag);
  const body = await first.text();

  // The matching ETag: 304 with no body, still CORS, cache and ETag headers.
  const notModified = await fetch(
    new Request("https://api.kaleidl.org/mcp/server-card", {
      headers: { "if-none-match": etag },
    }),
  );
  assert.equal(notModified.status, 304);
  for (const [name, value] of Object.entries(MCP_SERVER_CARD_CORS_HEADERS)) {
    assert.equal(notModified.headers.get(name), value, name);
  }
  assert.equal(notModified.headers.get("cache-control"), "public, max-age=3600");
  assert.equal(notModified.headers.get("etag"), etag);
  assert.equal(notModified.headers.get("content-type"), null);
  assert.equal(await notModified.text(), "");

  // Entity-tag list, weak comparison form and "*" all match; a stale tag
  // answers the card again.
  for (const header of [`W/${etag}`, `"other", ${etag}`, "*"]) {
    const res = await fetch(
      new Request("https://api.kaleidl.org/mcp/server-card", {
        headers: { "if-none-match": header },
      }),
    );
    assert.equal(res.status, 304, header);
    assert.equal(await res.text(), "", header);
  }
  for (const header of ['"stale"', 'W/"stale"']) {
    const res = await fetch(
      new Request("https://api.kaleidl.org/mcp/server-card", {
        headers: { "if-none-match": header },
      }),
    );
    assert.equal(res.status, 200, header);
    assert.equal(await res.text(), body, header);
  }

  // A different version changes the body and so the ETag.
  assert.notEqual(
    await serverCardEtag(serverCardJson("0.0.1")),
    await serverCardEtag(serverCardJson(packageJson.version)),
  );
});

test("ifNoneMatchMatches compares entity tags weakly", () => {
  assert.equal(ifNoneMatchMatches(null, '"abc"'), false);
  assert.equal(ifNoneMatchMatches("", '"abc"'), false);
  assert.equal(ifNoneMatchMatches('"abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('W/"abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('"xyz", "abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('"a,b", "abc"', '"abc"'), true);
  assert.equal(ifNoneMatchMatches('"a,b"', '"abc"'), false);
  assert.equal(ifNoneMatchMatches("*", '"abc"'), true);
  assert.equal(ifNoneMatchMatches('"abcd"', '"abc"'), false);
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
    ["GET", "/mcp", "POST"],
    ["DELETE", "/mcp", "POST"],
    ["PUT", "/mcp", "POST"],
    ["POST", "/mcp/server-card", "GET"],
    ["DELETE", "/mcp/server-card", "GET"],
    ["PUT", "/mcp/server-card", "GET"],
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
// The MCP Streamable HTTP endpoint (POST /mcp) — protocol tests, no wasm
// ---------------------------------------------------------------------------

function mcpPost(
  fetch: FetchHandler,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return post(fetch, "/mcp", body, headers);
}

function jsonRpcRequest(id: number | string, method: string, params?: unknown) {
  return { jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) };
}

function jsonRpcNotification(method: string, params?: unknown) {
  return { jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) };
}

async function rpcBody(res: Response): Promise<any> {
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  expectCors(res);
  return res.json();
}

test("POST /mcp negotiates the Streamable HTTP MCP revisions", () => {
  assert.deepEqual([...MCP_HTTP_PROTOCOL_VERSIONS], ["2025-11-25", "2025-06-18", "2025-03-26"]);
  assert.deepEqual([...MCP_HTTP_MODERN_PROTOCOL_VERSIONS], ["2026-07-28"]);
  assert.deepEqual([...MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS], [
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
  ]);
  assert.equal(MCP_HTTP_DEFAULT_PROTOCOL_VERSION, "2025-11-25");
  assert.equal(MCP_HTTP_ASSUMED_PROTOCOL_VERSION, "2025-03-26");
  // The modern era is every date-form revision from 2026-07-28 on.
  assert.equal(isModernProtocolVersion("2026-07-28"), true);
  assert.equal(isModernProtocolVersion("2026-08-01"), true);
  assert.equal(isModernProtocolVersion("2027-01-01"), true);
  assert.equal(isModernProtocolVersion("2025-11-25"), false);
  assert.equal(isModernProtocolVersion("garbage"), false);
  assert.equal(isProtocolVersionString("2025-11-25"), true);
  assert.equal(isProtocolVersionString("2026-7-28"), false);
  // Mcp-Name header values decode the Base64 sentinel form.
  assert.equal(decodeMcpHeaderValue("get_weather"), "get_weather");
  assert.equal(decodeMcpHeaderValue("=?base64?Z2V0X3dlYXRoZXI=?="), "get_weather");
  assert.equal(decodeMcpHeaderValue("=?base64?SGVsbG8sIOS4lueVjA==?="), "Hello, 世界");
  assert.equal(decodeMcpHeaderValue("=?base64?not valid base64!?="), null);
  assert.equal(decodeMcpHeaderValue("=?base64?broken"), null);
});

test("POST /mcp initialize, notifications/initialized, ping and tools/list", async () => {
  const fetch = stubApp();

  const init = await mcpPost(
    fetch,
    jsonRpcRequest(1, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    }),
    { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
  );
  assert.equal(init.status, 200);
  assert.equal(init.headers.get("content-type"), "application/json");
  const initBody = await rpcBody(init);
  assert.equal(initBody.jsonrpc, "2.0");
  assert.equal(initBody.id, 1);
  assert.equal(initBody.result.protocolVersion, "2025-06-18");
  assert.deepEqual(initBody.result.capabilities, {
    tools: { listChanged: false },
    resources: { listChanged: false },
    prompts: { listChanged: false },
    completions: {},
    extensions: { [MCP_APP_EXTENSION]: {} },
  });
  assert.deepEqual(initBody.result.serverInfo, { name: "kaleidl", version: packageJson.version });
  assert.equal(typeof initBody.result.instructions, "string");
  assert.ok(initBody.result.instructions.length > 0);

  // Each supported revision is echoed; an unsupported or unknown request
  // answers the latest Streamable HTTP revision.
  const negotiations: [string, string][] = [
    ["2025-11-25", "2025-11-25"],
    ["2025-06-18", "2025-06-18"],
    ["2025-03-26", "2025-03-26"],
    ["2024-11-05", "2025-11-25"], // HTTP+SSE era: not a Streamable HTTP revision
    ["2026-07-28", "2025-11-25"], // modern revision: initialize is a legacy method
    ["1999-01-01", "2025-11-25"],
  ];
  for (const [version, expected] of negotiations) {
    const res = await mcpPost(fetch, jsonRpcRequest(2, "initialize", { protocolVersion: version }));
    assert.equal(res.status, 200, version);
    assert.equal((await rpcBody(res)).result.protocolVersion, expected, version);
  }

  // A notification (notifications/initialized, or any message without an
  // id) is accepted with 202 and no body.
  for (const notification of [
    jsonRpcNotification("notifications/initialized"),
    jsonRpcNotification("notifications/cancelled", { requestId: 1 }),
    jsonRpcNotification("tools/call", { name: "label_document" }),
  ]) {
    const res = await mcpPost(fetch, notification);
    assert.equal(res.status, 202);
    expectCors(res);
    assert.equal(await res.text(), "");
  }

  // ping; the MCP-Protocol-Version header is optional (assumed 2025-03-26)
  // and accepted on every supported revision; an Mcp-Session-Id is ignored.
  const ping = await mcpPost(fetch, jsonRpcRequest(3, "ping"));
  assert.equal(ping.status, 200);
  assert.deepEqual(await rpcBody(ping), { jsonrpc: "2.0", id: 3, result: {} });
  for (const version of MCP_HTTP_PROTOCOL_VERSIONS) {
    const res = await mcpPost(fetch, jsonRpcRequest(4, "ping"), {
      "mcp-protocol-version": version,
      "mcp-session-id": "client-supplied-session",
    });
    assert.equal(res.status, 200, version);
    assert.deepEqual(await rpcBody(res), { jsonrpc: "2.0", id: 4, result: {} });
  }

  // tools/list advertises exactly the shared stdio registry.
  const listed = await mcpPost(fetch, jsonRpcRequest(5, "tools/list"));
  assert.equal(listed.status, 200);
  const listBody = await rpcBody(listed);
  assert.equal(listBody.result.tools.length, 12);
  assert.deepEqual(listBody.result.tools, MCP_TOOLS);
  assert.deepEqual(
    listBody.result.tools.map((tool: any) => tool.name),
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

  // A tool that needs no profile loads runs without touching the runtime
  // (the stub runtime throws if reached).
  const conventionCall = await mcpPost(
    fetch,
    jsonRpcRequest(6, "tools/call", { name: "get_convention", arguments: { id: "ietf-rfc" } }),
  );
  assert.equal(conventionCall.status, 200);
  const conventionBody = await rpcBody(conventionCall);
  assert.equal(conventionBody.result.isError, undefined);
  const entry = JSON.parse(conventionBody.result.content[0].text);
  assert.equal(entry.id, "ietf-rfc");
  assert.equal(typeof entry.lml, "string");
});

test("POST /mcp answers JSON-RPC protocol errors and validates MCP-Protocol-Version", async () => {
  const fetch = stubApp();

  // An unsupported legacy-shape MCP-Protocol-Version header is a 400 in the
  // uniform worker error envelope.
  for (const version of ["2024-11-05", "garbage", ""]) {
    const res = await mcpPost(fetch, jsonRpcRequest(1, "ping"), { "mcp-protocol-version": version });
    assert.equal(res.status, 400, JSON.stringify(version));
    expectCors(res);
    const error = await errorOf(res);
    assert.equal(error.code, "KALEIDL_INVALID_REQUEST");
    assert.match(error.message, /MCP-Protocol-Version/);
  }

  // Unknown method: JSON-RPC -32601, HTTP 200.
  const unknown = await mcpPost(fetch, jsonRpcRequest(2, "logging/setLevel", { level: "info" }));
  assert.equal(unknown.status, 200);
  const unknownBody = await rpcBody(unknown);
  assert.equal(unknownBody.id, 2);
  assert.equal(unknownBody.error.code, -32601);
  assert.match(unknownBody.error.message, /Method not found/);

  // Invalid params: unknown tool, missing name, non-object arguments,
  // undeclared argument — JSON-RPC -32602, HTTP 200.
  const invalidParams: unknown[] = [
    jsonRpcRequest(3, "tools/call", { name: "no_such_tool", arguments: {} }),
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { arguments: {} } },
    jsonRpcRequest(5, "tools/call", { name: "list_sequences", arguments: "nope" }),
    { jsonrpc: "2.0", id: 6, method: "tools/call" },
    jsonRpcRequest(7, "tools/call", { name: "list_sequences", arguments: { extra: true } }),
    jsonRpcRequest(8, "tools/call", { name: "validate_profile", arguments: { profile: 42 } }),
  ];
  for (const message of invalidParams) {
    const res = await mcpPost(fetch, message);
    assert.equal(res.status, 200, JSON.stringify(message));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(message));
  }

  // Invalid request (-32600): wrong envelope version, missing method, a
  // non-object, and a batch array — HTTP 400 with a JSON-RPC error.
  const invalidRequests: [unknown, unknown][] = [
    [{ jsonrpc: "1.0", id: 9, method: "ping" }, 9],
    [{ jsonrpc: "2.0", id: 10 }, 10],
    [[jsonRpcRequest(11, "ping")], null],
    [42, null],
    ['"ping"', null], // a JSON string body, not a JSON-RPC object
    [{ jsonrpc: "2.0", id: { bad: true }, method: "ping" }, null],
  ];
  for (const [message, id] of invalidRequests) {
    const res = await mcpPost(fetch, message);
    assert.equal(res.status, 400, JSON.stringify(message));
    const body = await rpcBody(res);
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, id);
    assert.equal(body.error.code, -32600);
    assert.match(body.error.message, /Invalid Request/);
  }

  // Parse error (-32700): HTTP 400, id null.
  for (const raw of ["{not json", ""]) {
    const res = await mcpPost(fetch, raw);
    assert.equal(res.status, 400, JSON.stringify(raw));
    const body = await rpcBody(res);
    assert.equal(body.jsonrpc, "2.0");
    assert.equal(body.id, null);
    assert.equal(body.error.code, -32700);
    assert.match(body.error.message, /^Parse error/);
  }

  // A body over 1 MiB answers 413 with the worker envelope.
  const huge = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "ping",
    params: { pad: "x".repeat(MAX_BODY_BYTES) },
  });
  const tooLarge = await mcpPost(fetch, huge);
  assert.equal(tooLarge.status, 413);
  expectCors(tooLarge);
  assert.equal((await errorOf(tooLarge)).code, "KALEIDL_PAYLOAD_TOO_LARGE");
});

// ---------------------------------------------------------------------------
// The MCP 2026-07-28 modern era over Streamable HTTP (kaleidl/kaleidl-ts#161)
// ---------------------------------------------------------------------------

const MODERN_VERSION = "2026-07-28";

function modernMeta(version: string = MODERN_VERSION): Record<string, unknown> {
  return {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
}

function modernRpc(
  id: number | string,
  method: string,
  params: Record<string, unknown> = {},
  version: string = MODERN_VERSION,
) {
  return {
    jsonrpc: "2.0",
    id,
    method,
    params: { ...params, _meta: modernMeta(version) },
  };
}

/** The headers a conforming 2026-07-28 client sends for `body`, with
 * overrides; a null override omits the header. */
function modernHeaders(
  body: any,
  overrides: Record<string, string | null> = {},
): Record<string, string> {
  const out: Record<string, string> = { "mcp-protocol-version": MODERN_VERSION };
  if (typeof body?.method === "string") out["mcp-method"] = body.method;
  const name = body?.params?.name ?? body?.params?.uri;
  if (typeof name === "string") out["mcp-name"] = name;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) delete out[key];
    else out[key] = value;
  }
  return out;
}

function modernPost(
  fetch: FetchHandler,
  body: unknown,
  overrides: Record<string, string | null> = {},
): Promise<Response> {
  return mcpPost(fetch, body, modernHeaders(body, overrides));
}

test("POST /mcp 2026-07-28 server/discover returns versions, capabilities, serverInfo and caching", async () => {
  const fetch = stubApp();
  const res = await modernPost(fetch, modernRpc(1, "server/discover"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  const response = await rpcBody(res);
  assert.equal(response.jsonrpc, "2.0");
  assert.equal(response.id, 1);
  const result = response.result;
  assert.equal(result.resultType, "complete");
  assert.deepEqual(result.supportedVersions, [
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
  ]);
  assert.deepEqual(result.capabilities, {
    tools: { listChanged: false },
    resources: { listChanged: false },
    prompts: { listChanged: false },
    completions: {},
    extensions: { [MCP_APP_EXTENSION]: {} },
  });
  assert.equal(typeof result.instructions, "string");
  assert.ok(result.instructions.length > 0);
  assert.deepEqual(result._meta, {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  });
  assert.equal(result.ttlMs, MCP_DISCOVER_TTL_MS);
  assert.equal(result.cacheScope, MCP_CACHE_SCOPE);
  assert.equal(result.protocolVersion, undefined);

  // Inbound session and stream-resumption headers are ignored, and no
  // session id is minted or echoed.
  const ignored = await modernPost(fetch, modernRpc(2, "server/discover"), {
    "mcp-session-id": "client-supplied-session",
    "last-event-id": "42",
  });
  assert.equal(ignored.status, 200);
  assert.equal(ignored.headers.get("mcp-session-id"), null);
  assert.deepEqual((await rpcBody(ignored)).result, result);
});

test("POST /mcp 2026-07-28 validates MCP-Protocol-Version, Mcp-Method and Mcp-Name headers", async () => {
  const fetch = stubApp();
  const discover = modernRpc(1, "server/discover");

  // Missing MCP-Protocol-Version header: 400 HeaderMismatch (-32020).
  const noVersion = await modernPost(fetch, discover, { "mcp-protocol-version": null });
  assert.equal(noVersion.status, 400);
  const noVersionBody = await rpcBody(noVersion);
  assert.equal(noVersionBody.id, 1);
  assert.equal(noVersionBody.error.code, -32020);
  assert.match(noVersionBody.error.message, /^Header mismatch: missing required MCP-Protocol-Version/);

  // Missing and mismatched Mcp-Method header.
  const noMethod = await modernPost(fetch, discover, { "mcp-method": null });
  assert.equal(noMethod.status, 400);
  const noMethodBody = await rpcBody(noMethod);
  assert.equal(noMethodBody.error.code, -32020);
  assert.match(noMethodBody.error.message, /missing required Mcp-Method/);
  const wrongMethod = await modernPost(fetch, discover, { "mcp-method": "tools/list" });
  assert.equal(wrongMethod.status, 400);
  const wrongMethodBody = await rpcBody(wrongMethod);
  assert.equal(wrongMethodBody.error.code, -32020);
  assert.equal(
    wrongMethodBody.error.message,
    'Header mismatch: Mcp-Method header value "tools/list" does not match body value "server/discover"',
  );

  // Missing and mismatched Mcp-Name on tools/call.
  const call = modernRpc(2, "tools/call", {
    name: "get_convention",
    arguments: { id: "ietf-rfc" },
  });
  const noName = await modernPost(fetch, call, { "mcp-name": null });
  assert.equal(noName.status, 400);
  const noNameBody = await rpcBody(noName);
  assert.equal(noNameBody.error.code, -32020);
  assert.match(noNameBody.error.message, /missing required Mcp-Name/);
  const wrongName = await modernPost(fetch, call, { "mcp-name": "get_flavor" });
  assert.equal(wrongName.status, 400);
  const wrongNameBody = await rpcBody(wrongName);
  assert.equal(wrongNameBody.error.code, -32020);
  assert.equal(
    wrongNameBody.error.message,
    'Header mismatch: Mcp-Name header value "get_flavor" does not match body value "get_convention"',
  );
  // The Mcp-Name requirement also applies to resources/read and prompts/get.
  const readNoName = await modernPost(
    fetch,
    modernRpc(3, "resources/read", { uri: "file:///x" }),
    { "mcp-name": null },
  );
  assert.equal(readNoName.status, 400);
  assert.equal((await rpcBody(readNoName)).error.code, -32020);

  // Mcp-Name in the Base64 sentinel form is decoded before comparing.
  const encodedName = `=?base64?${Buffer.from("get_convention", "utf-8").toString("base64")}?=`;
  const encoded = await modernPost(fetch, call, { "mcp-name": encodedName });
  assert.equal(encoded.status, 200);
  assert.equal((await rpcBody(encoded)).result.resultType, "complete");
  // A malformed sentinel value is a header mismatch.
  const badSentinel = await modernPost(fetch, call, { "mcp-name": "=?base64?broken" });
  assert.equal(badSentinel.status, 400);
  assert.equal((await rpcBody(badSentinel)).error.code, -32020);

  // MCP-Protocol-Version header and body _meta protocolVersion must match.
  const mismatch = await mcpPost(
    fetch,
    modernRpc(4, "server/discover", {}, "2027-01-01"),
    { "mcp-protocol-version": MODERN_VERSION, "mcp-method": "server/discover" },
  );
  assert.equal(mismatch.status, 400);
  const mismatchBody = await rpcBody(mismatch);
  assert.equal(mismatchBody.id, 4);
  assert.equal(mismatchBody.error.code, -32020);
  assert.equal(
    mismatchBody.error.message,
    'Header mismatch: MCP-Protocol-Version header value "2026-07-28" does not match body value "2027-01-01"',
  );
});

test("POST /mcp 2026-07-28 version negotiation and required _meta fields", async () => {
  const fetch = stubApp();

  // An unsupported modern revision: 400 UnsupportedProtocolVersionError
  // (-32022) listing the versions the endpoint supports.
  for (const version of ["2027-01-01", "1900-01-01"]) {
    const res = await mcpPost(fetch, modernRpc(1, "server/discover", {}, version), {
      "mcp-protocol-version": version,
      "mcp-method": "server/discover",
    });
    assert.equal(res.status, 400, version);
    const body = await rpcBody(res);
    assert.equal(body.id, 1);
    assert.equal(body.error.code, -32022);
    assert.equal(body.error.message, "Unsupported protocol version");
    assert.deepEqual(body.error.data, {
      supported: [...MCP_HTTP_SUPPORTED_PROTOCOL_VERSIONS],
      requested: version,
    });
  }

  // A legacy revision named in both the header and _meta is not a modern
  // per-request protocol version: UnsupportedProtocolVersionError (-32022).
  const legacyMeta = await mcpPost(fetch, modernRpc(2, "ping", {}, "2025-06-18"), {
    "mcp-protocol-version": "2025-06-18",
    "mcp-method": "ping",
  });
  assert.equal(legacyMeta.status, 400);
  const legacyMetaBody = await rpcBody(legacyMeta);
  assert.equal(legacyMetaBody.error.code, -32022);
  assert.equal(legacyMetaBody.error.data.requested, "2025-06-18");

  // A non-date protocol version header on a modern body is a header mismatch.
  const malformedHeader = await mcpPost(fetch, modernRpc(3, "ping"), {
    "mcp-protocol-version": "garbage",
    "mcp-method": "ping",
  });
  assert.equal(malformedHeader.status, 400);
  assert.equal((await rpcBody(malformedHeader)).error.code, -32020);

  // A body without _meta behind modern headers: missing required _meta
  // field -> 400 invalid params (-32602).
  const noMeta = await mcpPost(fetch, jsonRpcRequest(5, "ping"), {
    "mcp-protocol-version": MODERN_VERSION,
    "mcp-method": "ping",
  });
  assert.equal(noMeta.status, 400);
  const noMetaBody = await rpcBody(noMeta);
  assert.equal(noMetaBody.id, 5);
  assert.equal(noMetaBody.error.code, -32602);
  assert.match(noMetaBody.error.message, /io\.modelcontextprotocol\/protocolVersion/);

  // Missing clientCapabilities is also -32602, 400.
  const noCapabilities = await modernPost(fetch, {
    jsonrpc: "2.0",
    id: 6,
    method: "ping",
    params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN_VERSION } },
  });
  assert.equal(noCapabilities.status, 400);
  assert.equal((await rpcBody(noCapabilities)).error.code, -32602);
});

test("POST /mcp 2026-07-28 ping, tools/list, tools/call, unknown methods and notifications", async () => {
  const fetch = stubApp();
  const serverInfoMeta = {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  };

  // ping: resultType + serverInfo _meta.
  const ping = await modernPost(fetch, modernRpc(1, "ping"));
  assert.equal(ping.status, 200);
  assert.deepEqual(await rpcBody(ping), {
    jsonrpc: "2.0",
    id: 1,
    result: { resultType: "complete", _meta: serverInfoMeta },
  });

  // tools/list: the twelve tools in a deterministic order, with ttlMs,
  // cacheScope, resultType and _meta.
  const listed = await modernPost(fetch, modernRpc(2, "tools/list"));
  assert.equal(listed.status, 200);
  const listBody = await rpcBody(listed);
  assert.equal(listBody.result.resultType, "complete");
  assert.deepEqual(listBody.result.tools, MCP_TOOLS);
  assert.equal(listBody.result.ttlMs, MCP_TOOLS_LIST_TTL_MS);
  assert.equal(listBody.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(listBody.result._meta, serverInfoMeta);
  assert.deepEqual(Object.keys(listBody.result).sort(), [
    "_meta",
    "cacheScope",
    "resultType",
    "tools",
    "ttlMs",
  ]);
  for (let i = 0; i < 2; i += 1) {
    const again = await modernPost(fetch, modernRpc(3 + i, "tools/list"));
    assert.deepEqual(
      (await rpcBody(again)).result.tools.map((tool: any) => tool.name),
      MCP_TOOLS.map((tool) => tool.name),
    );
  }

  // tools/call: the text payload is unchanged from the legacy era, wrapped
  // with resultType and _meta; the legacy call keeps the legacy shape.
  const call = modernRpc(5, "tools/call", {
    name: "get_convention",
    arguments: { id: "ietf-rfc" },
  });
  const called = await modernPost(fetch, call);
  assert.equal(called.status, 200);
  const callBody = await rpcBody(called);
  assert.equal(callBody.result.resultType, "complete");
  assert.deepEqual(callBody.result._meta, serverInfoMeta);
  assert.equal(callBody.result.isError, undefined);
  assert.equal(JSON.parse(callBody.result.content[0].text).id, "ietf-rfc");
  const legacyCall = await mcpPost(
    fetch,
    jsonRpcRequest(6, "tools/call", {
      name: "get_convention",
      arguments: { id: "ietf-rfc" },
    }),
  );
  assert.equal(legacyCall.status, 200);
  const legacyBody = await rpcBody(legacyCall);
  assert.deepEqual(Object.keys(legacyBody.result), ["content", "structuredContent"]);
  assert.equal(legacyBody.result.content[0].text, callBody.result.content[0].text);
  assert.deepEqual(legacyBody.result.structuredContent, callBody.result.structuredContent);

  // A tool execution failure is a successful result with isError: true.
  const failed = await modernPost(
    fetch,
    modernRpc(7, "tools/call", { name: "get_convention", arguments: { id: "nope" } }),
  );
  assert.equal(failed.status, 200);
  const failedBody = await rpcBody(failed);
  assert.equal(failedBody.result.resultType, "complete");
  assert.equal(failedBody.result.isError, true);
  assert.match(failedBody.result.content[0].text, /^KALEIDL_UNKNOWN_CONVENTION: /);
  assert.deepEqual(failedBody.result._meta, serverInfoMeta);

  // Invalid params in the modern era: HTTP 400 with -32602.
  const invalidParams = [
    modernRpc(8, "tools/call", { name: "no_such_tool", arguments: {} }),
    modernRpc(9, "tools/call", { arguments: {} }),
    modernRpc(10, "tools/call", { name: "list_sequences", arguments: { extra: true } }),
  ];
  for (const message of invalidParams) {
    const res = await modernPost(fetch, message);
    assert.equal(res.status, 400, JSON.stringify(message));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(message));
  }

  // Unimplemented methods in the modern era: HTTP 404 with -32601 — including
  // the legacy initialize handshake.
  const unknownMethods = [
    modernRpc(11, "logging/setLevel", { level: "info" }),
    modernRpc(12, "resources/subscribe", { uri: "kaleidl://sequences" }),
    modernRpc(15, "initialize", { protocolVersion: MODERN_VERSION }),
  ];
  for (const message of unknownMethods) {
    const res = await modernPost(fetch, message);
    assert.equal(res.status, 404, message.method);
    const body = await rpcBody(res);
    assert.equal(body.id, message.id, message.method);
    assert.equal(body.error.code, -32601, message.method);
    assert.match(body.error.message, /Method not found/, message.method);
  }

  // A modern header on a body with no modern _meta and no Mcp-Method
  // header: 400 HeaderMismatch, not a legacy request.
  const headerOnlyModern = await mcpPost(fetch, jsonRpcRequest(16, "ping"), {
    "mcp-protocol-version": MODERN_VERSION,
  });
  assert.equal(headerOnlyModern.status, 400);
  const headerOnlyBody = await rpcBody(headerOnlyModern);
  assert.equal(headerOnlyBody.id, 16);
  assert.equal(headerOnlyBody.error.code, -32020);
  assert.match(headerOnlyBody.error.message, /missing required Mcp-Method/);

  // A modern notification POST (no id) is accepted with 202 and no body.
  const notification = await mcpPost(
    fetch,
    jsonRpcNotification("notifications/initialized"),
    { "mcp-protocol-version": MODERN_VERSION },
  );
  assert.equal(notification.status, 202);
  expectCors(notification);
  assert.equal(await notification.text(), "");

  // A non-object body behind a modern header: invalid request (-32600), 400.
  const nonObject = await mcpPost(fetch, 42, { "mcp-protocol-version": MODERN_VERSION });
  assert.equal(nonObject.status, 400);
  assert.equal((await rpcBody(nonObject)).error.code, -32600);
});

// ---------------------------------------------------------------------------
// Structured tool output, resources and prompts over POST /mcp
// (kaleidl/kaleidl-ts#162)
// ---------------------------------------------------------------------------

const TOOL_FIXTURES: Array<[string, Record<string, unknown>]> = [
  ["validate_profile", { profile: goldenYaml, format: "yaml" }],
  ["lint_profile", { profile: goldenYaml, format: "yaml" }],
  ["label_document", { profile: goldenYaml, format: "yaml", document: goldenTree }],
  ["format_lml", { profile: goldenYaml, format: "yaml" }],
  ["list_sequences", {}],
  ["explain_label", { profile: goldenYaml, format: "yaml", document: goldenTree, element_id: "scope" }],
  ["lint_document", { document: goldenTree }],
  ["label_report", { profile: goldenYaml, format: "yaml", document: goldenTree }],
  ["list_conventions", {}],
  ["get_convention", { id: "ietf-rfc" }],
  ["list_flavors", {}],
  ["get_flavor", { id: "iso" }],
];

test("POST /mcp tools/call returns structuredContent validated against outputSchema in both eras", async () => {
  const fetch = stubApp();
  for (const [index, [name, args]] of TOOL_FIXTURES.entries()) {
    const tool = MCP_TOOLS.find((candidate) => candidate.name === name);
    assert.ok(tool, `MCP_TOOLS advertises ${name}`);
    assert.equal(tool!.outputSchema.type, "object");

    const legacyRes = await mcpPost(
      fetch,
      jsonRpcRequest(1 + index, "tools/call", { name, arguments: args }),
    );
    assert.equal(legacyRes.status, 200, name);
    const legacyResult = (await rpcBody(legacyRes)).result;
    assert.equal(legacyResult.isError, undefined, name);
    assert.equal(legacyResult.content.length, 1, name);
    assert.equal(legacyResult.content[0].type, "text", name);
    assert.deepEqual(
      legacyResult.structuredContent,
      JSON.parse(legacyResult.content[0].text),
      `${name} structuredContent equals the text JSON (legacy)`,
    );
    assert.deepEqual(
      validateJsonSchema(tool!.outputSchema, legacyResult.structuredContent),
      [],
      `${name} legacy structuredContent conforms to outputSchema`,
    );

    const modernRes = await modernPost(
      fetch,
      modernRpc(100 + index, "tools/call", { name, arguments: args }),
    );
    assert.equal(modernRes.status, 200, name);
    const modernResult = (await rpcBody(modernRes)).result;
    assert.equal(modernResult.resultType, "complete", name);
    assert.equal(modernResult.isError, undefined, name);
    assert.deepEqual(modernResult.structuredContent, legacyResult.structuredContent, name);
    assert.deepEqual(
      validateJsonSchema(tool!.outputSchema, modernResult.structuredContent),
      [],
      `${name} modern structuredContent conforms to outputSchema`,
    );
  }

  // Tool execution errors keep isError and the CODE: message text and
  // carry no structuredContent, in both eras.
  const legacyError = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(50, "tools/call", { name: "get_convention", arguments: { id: "nope" } }),
    ),
  );
  assert.equal(legacyError.result.isError, true);
  assert.match(legacyError.result.content[0].text, /^KALEIDL_UNKNOWN_CONVENTION: /);
  assert.equal("structuredContent" in legacyError.result, false);
  const modernError = await rpcBody(
    await modernPost(
      fetch,
      modernRpc(51, "tools/call", { name: "get_flavor", arguments: { id: "nope" } }),
    ),
  );
  assert.equal(modernError.result.resultType, "complete");
  assert.equal(modernError.result.isError, true);
  assert.match(modernError.result.content[0].text, /^KALEIDL_UNKNOWN_FLAVOR: /);
  assert.equal("structuredContent" in modernError.result, false);
});

test("POST /mcp resources/list, resources/templates/list and resources/read (legacy and modern)", async () => {
  const fetch = stubApp();
  const serverInfoMeta = {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  };

  // Legacy era: plain results.
  const listed = await rpcBody(await mcpPost(fetch, jsonRpcRequest(1, "resources/list")));
  assert.deepEqual(listed.result, { resources: MCP_RESOURCES });
  const templates = await rpcBody(await mcpPost(fetch, jsonRpcRequest(2, "resources/templates/list")));
  assert.deepEqual(templates.result, { resourceTemplates: MCP_RESOURCE_TEMPLATES });

  const sequences = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(3, "resources/read", { uri: "kaleidl://sequences" })),
  );
  assert.equal(sequences.result.contents.length, 1);
  assert.equal(sequences.result.contents[0].uri, "kaleidl://sequences");
  assert.equal(sequences.result.contents[0].mimeType, "application/json");
  assert.equal(JSON.parse(sequences.result.contents[0].text).sequences.length, 34);

  const ietf = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(4, "resources/read", { uri: "kaleidl://conventions/ietf-rfc" }),
    ),
  );
  const ietfPayload = JSON.parse(ietf.result.contents[0].text);
  assert.equal(ietfPayload.id, "ietf-rfc");
  assert.equal(typeof ietfPayload.lml, "string");
  assert.equal(typeof ietfPayload.yaml, "string");

  const iso = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(5, "resources/read", { uri: "kaleidl://flavors/iso" })),
  );
  assert.equal(JSON.parse(iso.result.contents[0].text).id, "iso");

  // Unknown resource: JSON-RPC -32602 with data.uri, HTTP 200 in the
  // legacy era.
  const unknownRes = await mcpPost(
    fetch,
    jsonRpcRequest(6, "resources/read", { uri: "kaleidl://conventions/nope" }),
  );
  assert.equal(unknownRes.status, 200);
  const unknownBody = await rpcBody(unknownRes);
  assert.equal(unknownBody.error.code, -32602);
  assert.equal(unknownBody.error.message, "Resource not found");
  assert.deepEqual(unknownBody.error.data, { uri: "kaleidl://conventions/nope" });
  const badUri = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(7, "resources/read", { uri: 42 })),
  );
  assert.equal(badUri.error.code, -32602);

  // Modern era: resultType, serverInfo, ttlMs and cacheScope; the
  // Mcp-Name header mirrors params.uri for resources/read.
  const modernListed = await modernPost(fetch, modernRpc(10, "resources/list"));
  assert.equal(modernListed.status, 200);
  const modernListedBody = await rpcBody(modernListed);
  assert.equal(modernListedBody.result.resultType, "complete");
  assert.deepEqual(modernListedBody.result.resources, MCP_RESOURCES);
  assert.equal(modernListedBody.result.ttlMs, MCP_RESOURCES_LIST_TTL_MS);
  assert.equal(modernListedBody.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(modernListedBody.result._meta, serverInfoMeta);

  const modernTemplates = await rpcBody(
    await modernPost(fetch, modernRpc(11, "resources/templates/list")),
  );
  assert.deepEqual(modernTemplates.result.resourceTemplates, MCP_RESOURCE_TEMPLATES);
  assert.equal(modernTemplates.result.ttlMs, MCP_RESOURCES_LIST_TTL_MS);
  assert.equal(modernTemplates.result.cacheScope, MCP_CACHE_SCOPE);
  assert.equal(modernTemplates.result.resultType, "complete");
  assert.deepEqual(modernTemplates.result._meta, serverInfoMeta);

  const modernRead = await modernPost(
    fetch,
    modernRpc(12, "resources/read", { uri: "kaleidl://flavors/wmo" }),
  );
  assert.equal(modernRead.status, 200);
  const modernReadBody = await rpcBody(modernRead);
  assert.equal(modernReadBody.result.resultType, "complete");
  assert.equal(modernReadBody.result.ttlMs, MCP_RESOURCES_READ_TTL_MS);
  assert.equal(modernReadBody.result.cacheScope, MCP_CACHE_SCOPE);
  assert.equal(JSON.parse(modernReadBody.result.contents[0].text).id, "wmo");
  assert.deepEqual(modernReadBody.result._meta, serverInfoMeta);

  // A modern resources/read of an unknown resource: HTTP 400 with -32602
  // (invalid params) and the URI in data.
  const modernUnknown = await modernPost(
    fetch,
    modernRpc(13, "resources/read", { uri: "kaleidl://nope" }),
  );
  assert.equal(modernUnknown.status, 400);
  const modernUnknownBody = await rpcBody(modernUnknown);
  assert.equal(modernUnknownBody.error.code, -32602);
  assert.equal(modernUnknownBody.error.message, "Resource not found");
  assert.deepEqual(modernUnknownBody.error.data, { uri: "kaleidl://nope" });
});

test("POST /mcp serves the MCP Apps label view (legacy and modern)", async () => {
  const fetch = stubApp();
  const serverInfoMeta = {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  };
  const viewTools = ["label_document", "explain_label", "lint_document", "label_report"];

  // tools/list: the four labeling tools declare _meta.ui.resourceUri in
  // both eras; no other tool carries _meta.
  const legacyTools = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(1, "tools/list")),
  );
  assert.deepEqual(
    legacyTools.result.tools.filter((tool: any) => tool._meta !== undefined).map((tool: any) => tool.name),
    viewTools,
  );
  for (const tool of legacyTools.result.tools) {
    if (viewTools.includes(tool.name)) {
      assert.deepEqual(tool._meta, { ui: { resourceUri: MCP_APP_RESOURCE_URI } });
    } else {
      assert.equal(tool._meta, undefined, `${tool.name} carries no _meta`);
    }
  }
  const modernTools = await rpcBody(await modernPost(fetch, modernRpc(2, "tools/list")));
  assert.deepEqual(modernTools.result.tools, legacyTools.result.tools);

  // resources/list advertises the view with the mcp-app MIME type and the
  // default-deny CSP, after the three JSON catalogue resources.
  const listed = await rpcBody(await mcpPost(fetch, jsonRpcRequest(3, "resources/list")));
  assert.deepEqual(
    listed.result.resources.map((resource: any) => resource.uri),
    ["kaleidl://sequences", "kaleidl://conventions", "kaleidl://flavors", MCP_APP_RESOURCE_URI],
  );
  const view = listed.result.resources.find((resource: any) => resource.uri === MCP_APP_RESOURCE_URI);
  assert.ok(view);
  assert.equal(view.mimeType, MCP_APP_MIME_TYPE);
  assert.deepEqual(view._meta, MCP_APP_UI_META);

  // Legacy resources/read: the bundled self-contained HTML page.
  const legacyRead = await rpcBody(
    await mcpPost(fetch, jsonRpcRequest(4, "resources/read", { uri: MCP_APP_RESOURCE_URI })),
  );
  assert.equal(legacyRead.result.contents.length, 1);
  const legacyContent = legacyRead.result.contents[0];
  assert.equal(legacyContent.uri, MCP_APP_RESOURCE_URI);
  assert.equal(legacyContent.mimeType, MCP_APP_MIME_TYPE);
  assert.equal(legacyContent.text, MCP_APP_HTML);
  assert.deepEqual(legacyContent._meta, MCP_APP_UI_META);
  assert.ok(legacyContent.text.startsWith("<!DOCTYPE html>"));
  assert.match(legacyContent.text, /ui\/notifications\/tool-result/);
  assert.equal(legacyContent.text.match(/<script\b/gi)?.length, 1);
  assert.doesNotMatch(legacyContent.text, /<script\b[^>]*\bsrc\s*=/i);
  assert.doesNotMatch(legacyContent.text, /<link\b/i);
  assert.doesNotMatch(legacyContent.text, /@import/i);

  // Modern resources/read: resultType, serverInfo, ttlMs, cacheScope and
  // the Mcp-Name header mirroring the ui:// URI.
  const modernRead = await modernPost(
    fetch,
    modernRpc(5, "resources/read", { uri: MCP_APP_RESOURCE_URI }),
  );
  assert.equal(modernRead.status, 200);
  const modernBody = await rpcBody(modernRead);
  assert.equal(modernBody.result.resultType, "complete");
  assert.equal(modernBody.result.ttlMs, MCP_RESOURCES_READ_TTL_MS);
  assert.equal(modernBody.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(modernBody.result._meta, serverInfoMeta);
  assert.equal(modernBody.result.contents[0].uri, MCP_APP_RESOURCE_URI);
  assert.equal(modernBody.result.contents[0].mimeType, MCP_APP_MIME_TYPE);
  assert.equal(modernBody.result.contents[0].text, MCP_APP_HTML);
  assert.deepEqual(modernBody.result.contents[0]._meta, MCP_APP_UI_META);
});

test("POST /mcp prompts/list and prompts/get (legacy and modern)", async () => {
  const fetch = stubApp();
  const serverInfoMeta = {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  };

  // Legacy era: plain results.
  const listed = await rpcBody(await mcpPost(fetch, jsonRpcRequest(1, "prompts/list")));
  assert.deepEqual(listed.result, { prompts: MCP_PROMPTS });
  assert.deepEqual(
    listed.result.prompts.map((prompt: any) => prompt.name),
    ["label-document", "validate-profile", "choose-profile"],
  );

  const label = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(2, "prompts/get", {
        name: "label-document",
        arguments: { profile: "PROFILE-TEXT", document: "{}" },
      }),
    ),
  );
  assert.equal(label.result.messages[0].role, "user");
  assert.equal(label.result.messages[0].content.type, "text");
  assert.match(label.result.messages[0].content.text, /label_document/);
  assert.match(label.result.messages[0].content.text, /PROFILE-TEXT/);

  // Invalid prompt names and missing required arguments: -32602, HTTP 200
  // in the legacy era.
  for (const [index, params] of [
    { name: "nope" },
    { name: "validate-profile" },
    { name: "validate-profile", arguments: { profile: 42 } },
    { name: "validate-profile", arguments: { profile: "x", extra: "y" } },
  ].entries()) {
    const res = await mcpPost(fetch, jsonRpcRequest(10 + index, "prompts/get", params));
    assert.equal(res.status, 200, JSON.stringify(params));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(params));
  }

  // Modern era: prompts/list is cacheable; prompts/get is not.
  const modernListed = await rpcBody(
    await modernPost(fetch, modernRpc(20, "prompts/list")),
  );
  assert.equal(modernListed.result.resultType, "complete");
  assert.deepEqual(modernListed.result.prompts, MCP_PROMPTS);
  assert.equal(modernListed.result.ttlMs, MCP_PROMPTS_LIST_TTL_MS);
  assert.equal(modernListed.result.cacheScope, MCP_CACHE_SCOPE);
  assert.deepEqual(modernListed.result._meta, serverInfoMeta);

  const modernPrompt = await modernPost(
    fetch,
    modernRpc(21, "prompts/get", {
      name: "choose-profile",
      arguments: { use_case: "ISO standards" },
    }),
  );
  assert.equal(modernPrompt.status, 200);
  const modernPromptBody = await rpcBody(modernPrompt);
  assert.equal(modernPromptBody.result.resultType, "complete");
  assert.equal(modernPromptBody.result.ttlMs, undefined);
  assert.equal(modernPromptBody.result.cacheScope, undefined);
  assert.match(modernPromptBody.result.messages[0].content.text, /list_conventions/);
  assert.match(modernPromptBody.result.messages[0].content.text, /ISO standards/);
  assert.deepEqual(modernPromptBody.result._meta, serverInfoMeta);

  // Missing required argument / unknown prompt are HTTP 400 with -32602 in
  // the modern era.
  for (const [index, params] of [
    { name: "validate-profile" },
    { name: "nope", arguments: {} },
  ].entries()) {
    const res = await modernPost(fetch, modernRpc(30 + index, "prompts/get", params));
    assert.equal(res.status, 400, JSON.stringify(params));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(params));
  }
});

test("POST /mcp completion/complete (legacy and modern)", async () => {
  const fetch = stubApp();
  const serverInfoMeta = {
    [META_SERVER_INFO]: { name: "kaleidl", version: packageJson.version },
  };
  const conventionIds = conventions().map((entry) => entry.id);
  const flavorIds = flavors().map((entry) => entry.id);
  const profileIds = [...conventionIds, ...flavorIds];

  // Legacy era: plain { completion } results with no resultType or _meta.
  const legacyConventions = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(1, "completion/complete", {
        ref: { type: "ref/resource", uri: "kaleidl://conventions/{id}" },
        argument: { name: "id", value: "" },
      }),
    ),
  );
  assert.deepEqual(legacyConventions.result, {
    completion: { values: conventionIds, total: 7, hasMore: false },
  });

  // Resource-template ids are prefix-filtered case-insensitively.
  const legacyFlavors = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(2, "completion/complete", {
        ref: { type: "ref/resource", uri: "kaleidl://flavors/{id}" },
        argument: { name: "id", value: "I" },
      }),
    ),
  );
  assert.deepEqual(legacyFlavors.result.completion, {
    values: flavorIds.filter((id) => id.startsWith("i")),
    total: 10,
    hasMore: false,
  });

  const legacyPrompt = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(3, "completion/complete", {
        ref: { type: "ref/prompt", name: "choose-profile" },
        argument: { name: "use_case", value: "iso" },
      }),
    ),
  );
  assert.deepEqual(legacyPrompt.result, {
    completion: { values: ["iso"], total: 1, hasMore: false },
  });

  const legacyFreeText = await rpcBody(
    await mcpPost(
      fetch,
      jsonRpcRequest(4, "completion/complete", {
        ref: { type: "ref/prompt", name: "label-document" },
        argument: { name: "profile", value: "x" },
      }),
    ),
  );
  assert.deepEqual(legacyFreeText.result, {
    completion: { values: [], total: 0, hasMore: false },
  });

  // Legacy era failures are -32602, HTTP 200.
  for (const [index, params] of [
    { ref: { type: "ref/prompt", name: "nope" }, argument: { name: "x", value: "" } },
    { ref: { type: "ref/resource", uri: "kaleidl://nope" }, argument: { name: "id", value: "" } },
    { ref: { type: "ref/prompt", name: "choose-profile" }, argument: { name: "nope", value: "" } },
    {
      ref: { type: "ref/resource", uri: "kaleidl://conventions/{id}" },
      argument: { name: "foo", value: "" },
    },
    {},
  ].entries()) {
    const res = await mcpPost(fetch, jsonRpcRequest(10 + index, "completion/complete", params));
    assert.equal(res.status, 200, JSON.stringify(params));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(params));
  }

  // Modern era: resultType, serverInfo _meta and no caching hints (the spec
  // does not mark completion results cacheable). Mcp-Method is required; no
  // Mcp-Name header is needed for completion/complete.
  const modernResource = await modernPost(
    fetch,
    modernRpc(20, "completion/complete", {
      ref: { type: "ref/resource", uri: "kaleidl://conventions/{id}" },
      argument: { name: "id", value: "i" },
    }),
  );
  assert.equal(modernResource.status, 200);
  const modernResourceBody = await rpcBody(modernResource);
  assert.equal(modernResourceBody.result.resultType, "complete");
  assert.deepEqual(modernResourceBody.result.completion, {
    values: ["ietf-rfc", "ieee-sa"],
    total: 2,
    hasMore: false,
  });
  assert.equal(modernResourceBody.result.ttlMs, undefined);
  assert.equal(modernResourceBody.result.cacheScope, undefined);
  assert.deepEqual(modernResourceBody.result._meta, serverInfoMeta);
  assert.deepEqual(Object.keys(modernResourceBody.result).sort(), [
    "_meta",
    "completion",
    "resultType",
  ]);

  const modernPrompt = await modernPost(
    fetch,
    modernRpc(21, "completion/complete", {
      ref: { type: "ref/prompt", name: "choose-profile" },
      argument: { name: "use_case", value: "" },
    }),
  );
  assert.equal(modernPrompt.status, 200);
  const modernPromptBody = await rpcBody(modernPrompt);
  assert.equal(modernPromptBody.result.resultType, "complete");
  assert.deepEqual(modernPromptBody.result.completion, {
    values: profileIds,
    total: 43,
    hasMore: false,
  });
  assert.deepEqual(modernPromptBody.result._meta, serverInfoMeta);

  // Modern era failures are HTTP 400 with -32602.
  for (const [index, params] of [
    { ref: { type: "ref/prompt", name: "nope" }, argument: { name: "x", value: "" } },
    { ref: { type: "ref/resource", uri: "kaleidl://nope" }, argument: { name: "id", value: "" } },
    { ref: { type: "ref/prompt", name: "choose-profile" }, argument: { name: "nope", value: "" } },
  ].entries()) {
    const res = await modernPost(fetch, modernRpc(30 + index, "completion/complete", params));
    assert.equal(res.status, 400, JSON.stringify(params));
    assert.equal((await rpcBody(res)).error.code, -32602, JSON.stringify(params));
  }

  // A modern completion/complete without the Mcp-Method header is a header
  // mismatch (HTTP 400, -32020).
  const noMethod = await modernPost(
    fetch,
    modernRpc(40, "completion/complete", {
      ref: { type: "ref/resource", uri: "kaleidl://conventions/{id}" },
      argument: { name: "id", value: "" },
    }),
    { "mcp-method": null },
  );
  assert.equal(noMethod.status, 400);
  assert.equal((await rpcBody(noMethod)).error.code, -32020);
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

const MCP_SMALL_PROFILE_YAML = `schema: mn112/1
instances:
- name: Style
  type: LabelStyle
  properties:
    name: "Minimal"
    contexts: [{ref: ClauseContext}]
    labellers: [{ref: ClauseLabeller}]
- name: ClauseContext
  type: LabelContext
  properties: { name: clause }
- name: ClauseTemplate
  type: LabelTemplate
  properties: { pattern: "%n" }
- name: ClauseGlobalTemplate
  type: LabelTemplate
  properties: { pattern: "{clause} %n" }
- name: ClauseLabeller
  type: Labeller
  properties:
    id: clause_labeller
    context: {ref: ClauseContext}
    type: clause
    sequence: {ref: DecimalNumericSequence}
    template: [{ref: ClauseTemplate}]
    global_template: [{ref: ClauseGlobalTemplate}]
`;

const MCP_SMALL_DOCUMENT = {
  root: {
    type: "document",
    id: "doc",
    context: "ClauseContext",
    children: [
      { type: "clause", id: "c1" },
      { type: "clause", id: "c2" },
    ],
  },
};

test("POST /mcp tools/call label_document labels a content tree and reports tool errors", { skip: SKIP }, async () => {
  const fetch = await wasmApp();
  const call = (id: number, name: string, args?: unknown) =>
    mcpPost(
      fetch,
      jsonRpcRequest(id, "tools/call", { name, ...(args === undefined ? {} : { arguments: args }) }),
    );

  // A small YAML profile, YAML format.
  const small = await call(1, "label_document", {
    profile: MCP_SMALL_PROFILE_YAML,
    format: "yaml",
    document: MCP_SMALL_DOCUMENT,
  });
  assert.equal(small.status, 200);
  const smallBody = await rpcBody(small);
  assert.equal(smallBody.result.isError, undefined);
  assert.deepEqual(JSON.parse(smallBody.result.content[0].text), {
    c1: { assignment: "1", reference: "Clause 1" },
    c2: { assignment: "2", reference: "Clause 2" },
  });

  // The golden LML profile hydrates through the worker runtime's wasm
  // core (compile_profile + loadProfileCompiled) and labels the golden
  // tree with the same handlers as the stdio server.
  const golden = await call(2, "label_document", { profile: goldenLml, document: goldenTree });
  assert.equal(golden.status, 200);
  const goldenBody = await rpcBody(golden);
  assert.equal(goldenBody.result.isError, undefined);
  const labels = JSON.parse(goldenBody.result.content[0].text);
  assert.equal(labels.scope.assignment, "1");
  assert.equal(labels.scope.reference, "Clause 1");
  for (const [id, expected] of Object.entries(goldenExpected as Record<string, any>)) {
    assert.deepEqual(labels[id], {
      assignment: expected.assignment,
      reference: expected.reference,
    });
  }

  // A profile that does not load is a tool error (isError: true) carrying
  // the KALEIDL_* code in its text content, not a JSON-RPC error.
  const badProfile = await call(3, "label_document", {
    profile: "nonsense {{",
    document: MCP_SMALL_DOCUMENT,
  });
  assert.equal(badProfile.status, 200);
  const badBody = await rpcBody(badProfile);
  assert.equal(badBody.error, undefined);
  assert.equal(badBody.result.isError, true);
  assert.equal(badBody.result.content.length, 1);
  assert.match(badBody.result.content[0].text, /^KALEIDL_PARSE_ERROR: /);

  // An unresolved profile reference is a tool error with its resolution
  // code (the wasm core's classification carries through).
  const unresolved = await call(4, "label_document", {
    profile: UNRESOLVED_LML,
    document: MCP_SMALL_DOCUMENT,
  });
  assert.equal(unresolved.status, 200);
  const unresolvedBody = await rpcBody(unresolved);
  assert.equal(unresolvedBody.result.isError, true);
  assert.match(unresolvedBody.result.content[0].text, /^KALEIDL_RESOLUTION_ERROR: /);

  // The shared handlers' argument validation: -32602.
  const missing = await call(5, "label_document", { profile: goldenLml });
  assert.equal(missing.status, 200);
  assert.equal((await rpcBody(missing)).error.code, -32602);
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

    const card = await worker.default.fetch(
      new Request("https://api.kaleidl.org/mcp/server-card"),
    );
    assert.equal(card.status, 200);
    assert.equal(card.headers.get("content-type"), MCP_SERVER_CARD_MIME_TYPE);
    assert.ok(card.headers.get("etag"));
    assert.deepEqual(await card.json(), serverCard(packageJson.version));

    const label = await post(worker.fetch, "/label", { profile: goldenLml, document: goldenTree });
    assert.equal(label.status, 200);
    const body: any = await label.json();
    assert.equal(body.labels.scope.assignment, "1");
    assert.equal(body.labels.scope.reference, "Clause 1");

    const mcpInit = await post(worker.fetch, "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "bundle", version: "1" },
      },
    });
    assert.equal(mcpInit.status, 200);
    assert.equal((await mcpInit.json()).result.capabilities.tools.listChanged, false);

    const mcpLabel = await post(worker.default.fetch, "/mcp", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "label_document", arguments: { profile: goldenLml, document: goldenTree } },
    });
    assert.equal(mcpLabel.status, 200);
    const mcpPayload = JSON.parse((await mcpLabel.json()).result.content[0].text);
    assert.equal(mcpPayload.scope.assignment, "1");
    assert.equal(mcpPayload.scope.reference, "Clause 1");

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
