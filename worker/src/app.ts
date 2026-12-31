/**
 * The hosted API router (kaleidl/kaleidl-ts#127): one `fetch(request, env)`
 * over the worker runtime.
 *
 *   GET  /health       → { status: "ok", version }        (package version)
 *   POST /label        → { profile, format?, files?, document, labels? }
 *                        → { labels: { id: { assignment, reference, hierarchical } }, manifest }
 *   POST /lint         → { profile, format?, files? } → { findings: [...] }
 *   POST /lint-document→ { document } → { findings: [{ code, severity, element, message }] }
 *   POST /label-report → { profile, format?, files?, document, labels? }
 *                        → { labels: { id: { assignment, reference } }, anchors, errors }
 *   POST /compile      → { profile, format?, files? } → the compiled profile JSON
 *   POST /validate     → { profile, format?, files? } → { valid, instances?, error? }
 *   POST /sarif        → { profile, format?, files? } → SARIF 2.1.0 (application/sarif+json)
 *   GET  /conventions  → { conventions: [{ id, title, description }] }
 *   GET  /conventions/{id} → { id, title, description, lml, yaml }
 *   GET  /flavors      → { flavors: [{ id, title, description }] }
 *   GET  /flavors/{id} → { id, title, description, lml, yaml }
 *   GET  /openapi.json → the OpenAPI 3.1 description (worker/openapi.json)
 *
 * Every profile-bearing route takes an optional `files` map (relative LML
 * module path → source text): the profile is then an LML entry source
 * compiled with `compileProfileWithImports`, base path "."; `format:
 * "yaml"` with `files` is a 400 `KALEIDL_INVALID_REQUEST`.
 *
 * Every response carries permissive CORS headers
 * (`Access-Control-Allow-Origin: *`) and `OPTIONS` preflights answer
 * 204. Failures use the uniform envelope `{ "error": { "code", "message" } }`:
 * 400 for invalid requests and profile parse/resolution errors, 413 for
 * bodies over 1 MiB, 404 for unknown routes, 405 for a known route with
 * the wrong method.
 */
import { convention, conventions, flavor, flavors } from "../../src/index.js";
import { classifyError, errorBody, HttpError, messageOf } from "./errors.js";
import type { ProfileFormat, WorkerRuntime } from "./runtime.js";

/** The body cap: 1 MiB (a profile and a document tree fit well inside). */
export const MAX_BODY_BYTES = 1024 * 1024;

/** The router's routes and the HTTP methods each answers — the OpenAPI
 * description's `paths` mirror this table (worker/test asserts it). A
 * `{id}` segment matches one non-empty path segment. */
export const ROUTES: Record<string, readonly string[]> = {
  "/health": ["GET"],
  "/label": ["POST"],
  "/lint": ["POST"],
  "/lint-document": ["POST"],
  "/label-report": ["POST"],
  "/compile": ["POST"],
  "/validate": ["POST"],
  "/sarif": ["POST"],
  "/conventions": ["GET"],
  "/conventions/{id}": ["GET"],
  "/flavors": ["GET"],
  "/flavors/{id}": ["GET"],
  "/openapi.json": ["GET"],
};

/** Sent on every response, including errors and preflights. */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export interface AppOptions {
  /** The runtime, initialized on first use (so `/health` and
   * `/openapi.json` stay available even if wasm loading fails). */
  runtime: () => Promise<WorkerRuntime> | WorkerRuntime;
  /** The package version reported by `/health`. */
  version: string;
  /** The OpenAPI 3.1 document served at `/openapi.json`. */
  openapi: Record<string, unknown>;
}

export type FetchHandler = (request: Request, env?: unknown) => Promise<Response>;

/** Builds the `fetch(request, env)` handler over `options`. */
export function createFetch(options: AppOptions): FetchHandler {
  return async function fetch(request: Request, _env?: unknown): Promise<Response> {
    try {
      return await handle(request, options);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

function jsonResponse(
  body: unknown,
  status = 200,
  contentType = "application/json",
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": contentType, ...CORS_HEADERS, ...extraHeaders },
  });
}

function textResponse(
  body: string,
  status = 200,
  contentType = "application/json",
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": contentType, ...CORS_HEADERS, ...extraHeaders },
  });
}

function errorResponse(error: unknown): Response {
  const classified = classifyError(error);
  return jsonResponse(
    errorBody({ code: classified.code, message: classified.message }),
    classified.status,
    "application/json",
    classified.headers ?? {},
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the request body, refusing anything over `MAX_BODY_BYTES`
 * (the Content-Length header first, then the stream itself — the header
 * may be absent or wrong). */
async function readBody(request: Request): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      throw new HttpError(
        413,
        "KALEIDL_PAYLOAD_TOO_LARGE",
        `request body is ${length} bytes; the cap is ${MAX_BODY_BYTES} bytes`,
      );
    }
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new HttpError(
        413,
        "KALEIDL_PAYLOAD_TOO_LARGE",
        `request body exceeds the cap of ${MAX_BODY_BYTES} bytes`,
      );
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const text = await readBody(request);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new HttpError(
      400,
      "KALEIDL_INVALID_REQUEST",
      `request body is not valid JSON: ${messageOf(error)}`,
    );
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "request body must be a JSON object");
  }
  return parsed;
}

interface ProfileRequest {
  profile: string;
  format?: ProfileFormat;
  files?: Record<string, string>;
}

function parseFiles(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) {
    throw new HttpError(
      400,
      "KALEIDL_INVALID_REQUEST",
      "`files` must be an object mapping relative LML module paths to source text",
    );
  }
  const files: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "") {
      throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`files` keys must be non-empty module paths");
    }
    if (typeof entry !== "string") {
      throw new HttpError(400, "KALEIDL_INVALID_REQUEST", `\`files.${key}\` must be a string`);
    }
    files[key] = entry;
  }
  return files;
}

function profileInput(body: Record<string, unknown>): ProfileRequest {
  if (typeof body.profile !== "string") {
    throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`profile` must be a string");
  }
  const input: ProfileRequest = { profile: body.profile };
  if (body.format !== undefined) {
    if (body.format !== "lml" && body.format !== "yaml") {
      throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`format` must be \"lml\" or \"yaml\"");
    }
    input.format = body.format;
  }
  if (body.files !== undefined) {
    input.files = parseFiles(body.files);
    if (input.format === "yaml") {
      throw new HttpError(
        400,
        "KALEIDL_INVALID_REQUEST",
        "`format`: \"yaml\" cannot be combined with `files`: profile modules are LML",
      );
    }
  }
  return input;
}

function documentInput(body: Record<string, unknown>): unknown {
  if (body.document === undefined) {
    throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`document` is required");
  }
  if (!isPlainObject(body.document)) {
    throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`document` must be a JSON object");
  }
  return body.document;
}

function parseLabels(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  if (!isPlainObject(value)) {
    throw new HttpError(
      400,
      "KALEIDL_INVALID_REQUEST",
      "`labels` must be an object mapping vocabulary keys to strings",
    );
  }
  const labels: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new HttpError(400, "KALEIDL_INVALID_REQUEST", `\`labels.${key}\` must be a string`);
    }
    labels[key] = entry;
  }
  return labels;
}

interface RouteMatch {
  pattern: string;
  params: Record<string, string>;
}

/** Matches a request path against ROUTES: an exact pattern first, then a
 * `{name}` segment pattern (one non-empty segment per placeholder). */
function matchRoute(path: string): RouteMatch | null {
  if (Object.prototype.hasOwnProperty.call(ROUTES, path)) {
    return { pattern: path, params: {} };
  }
  for (const pattern of Object.keys(ROUTES)) {
    if (!pattern.includes("{")) continue;
    const expected = pattern.split("/");
    const actual = path.split("/");
    if (expected.length !== actual.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < expected.length; i++) {
      const segment = expected[i];
      if (segment.startsWith("{") && segment.endsWith("}")) {
        if (actual[i] === "") {
          matched = false;
          break;
        }
        try {
          params[segment.slice(1, -1)] = decodeURIComponent(actual[i]);
        } catch {
          matched = false;
          break;
        }
      } else if (segment !== actual[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return { pattern, params };
  }
  return null;
}

function catalogueSummary(entry: { id: string; title: string; description: string }) {
  return { id: entry.id, title: entry.title, description: entry.description };
}

async function handle(request: Request, options: AppOptions): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const path = new URL(request.url).pathname;
  const match = matchRoute(path);
  if (!match) {
    throw new HttpError(404, "KALEIDL_NOT_FOUND", `no route for ${method} ${path}`);
  }
  const allowed = ROUTES[match.pattern];
  if (!allowed.includes(method)) {
    throw new HttpError(405, "KALEIDL_METHOD_NOT_ALLOWED", `${method} is not allowed on ${path}`, {
      Allow: allowed.join(", "),
    });
  }
  switch (match.pattern) {
    case "/health":
      return jsonResponse({ status: "ok", version: options.version });
    case "/openapi.json":
      return jsonResponse(options.openapi);
    case "/conventions":
      return jsonResponse({ conventions: conventions().map(catalogueSummary) });
    case "/conventions/{id}": {
      const entry = convention(match.params.id);
      if (!entry) {
        throw new HttpError(
          404,
          "KALEIDL_NOT_FOUND",
          `no convention with id ${JSON.stringify(match.params.id)}`,
        );
      }
      return jsonResponse(entry);
    }
    case "/flavors":
      return jsonResponse({ flavors: flavors().map(catalogueSummary) });
    case "/flavors/{id}": {
      const entry = flavor(match.params.id);
      if (!entry) {
        throw new HttpError(
          404,
          "KALEIDL_NOT_FOUND",
          `no flavor with id ${JSON.stringify(match.params.id)}`,
        );
      }
      return jsonResponse(entry);
    }
    case "/label": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const document = documentInput(body);
      const labels = parseLabels(body.labels);
      const runtime = await options.runtime();
      return jsonResponse(
        runtime.label({ ...profile, document, ...(labels ? { labels } : {}) }),
      );
    }
    case "/lint": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const runtime = await options.runtime();
      return jsonResponse(runtime.lint(profile));
    }
    case "/lint-document": {
      const body = await readJsonObject(request);
      const document = documentInput(body);
      const runtime = await options.runtime();
      return jsonResponse(runtime.lintDocument({ document }));
    }
    case "/label-report": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const document = documentInput(body);
      const labels = parseLabels(body.labels);
      const runtime = await options.runtime();
      return jsonResponse(
        runtime.labelReport({ ...profile, document, ...(labels ? { labels } : {}) }),
      );
    }
    case "/compile": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const runtime = await options.runtime();
      return textResponse(runtime.compile(profile));
    }
    case "/validate": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const runtime = await options.runtime();
      return jsonResponse(runtime.validate(profile));
    }
    case "/sarif": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const runtime = await options.runtime();
      return jsonResponse(runtime.sarif(profile), 200, "application/sarif+json");
    }
  }
  throw new HttpError(404, "KALEIDL_NOT_FOUND", `no route for ${method} ${path}`);
}
