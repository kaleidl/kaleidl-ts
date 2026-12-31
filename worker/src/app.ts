/**
 * The hosted API router (kaleidl/kaleidl-ts#127): one `fetch(request, env)`
 * over the worker runtime.
 *
 *   GET  /health       → { status: "ok", version }        (package version)
 *   POST /label        → { profile, format?, document, labels? }
 *                        → { labels: { id: { assignment, reference, hierarchical } }, manifest }
 *   POST /lint         → { profile, format? } → { findings: [...] }
 *   POST /validate     → { profile, format? } → { valid, instances?, error? }
 *   POST /sarif        → { profile, format? } → SARIF 2.1.0 (application/sarif+json)
 *   GET  /openapi.json → the OpenAPI 3.1 description (worker/openapi.json)
 *
 * Every response carries permissive CORS headers
 * (`Access-Control-Allow-Origin: *`) and `OPTIONS` preflights answer
 * 204. Failures use the uniform envelope `{ "error": { "code", "message" } }`:
 * 400 for invalid requests and profile parse/resolution errors, 413 for
 * bodies over 1 MiB, 404 for unknown routes, 405 for a known route with
 * the wrong method.
 */
import { classifyError, errorBody, HttpError, messageOf } from "./errors.js";
import type { ProfileFormat, WorkerRuntime } from "./runtime.js";

/** The body cap: 1 MiB (a profile and a document tree fit well inside). */
export const MAX_BODY_BYTES = 1024 * 1024;

/** The router's routes and the HTTP methods each answers — the OpenAPI
 * description's `paths` mirror this table (worker/test asserts it). */
export const ROUTES: Record<string, readonly string[]> = {
  "/health": ["GET"],
  "/label": ["POST"],
  "/lint": ["POST"],
  "/validate": ["POST"],
  "/sarif": ["POST"],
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

function profileInput(body: Record<string, unknown>): { profile: string; format?: ProfileFormat } {
  if (typeof body.profile !== "string") {
    throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`profile` must be a string");
  }
  const input: { profile: string; format?: ProfileFormat } = { profile: body.profile };
  if (body.format !== undefined) {
    if (body.format !== "lml" && body.format !== "yaml") {
      throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`format` must be \"lml\" or \"yaml\"");
    }
    input.format = body.format;
  }
  return input;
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

async function handle(request: Request, options: AppOptions): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  const path = new URL(request.url).pathname;
  const allowed = Object.prototype.hasOwnProperty.call(ROUTES, path) ? ROUTES[path] : undefined;
  if (!allowed) {
    throw new HttpError(404, "KALEIDL_NOT_FOUND", `no route for ${method} ${path}`);
  }
  if (!allowed.includes(method)) {
    throw new HttpError(405, "KALEIDL_METHOD_NOT_ALLOWED", `${method} is not allowed on ${path}`, {
      Allow: allowed.join(", "),
    });
  }
  switch (path) {
    case "/health":
      return jsonResponse({ status: "ok", version: options.version });
    case "/openapi.json":
      return jsonResponse(options.openapi);
    case "/label": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      if (body.document === undefined) {
        throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`document` is required");
      }
      if (!isPlainObject(body.document)) {
        throw new HttpError(400, "KALEIDL_INVALID_REQUEST", "`document` must be a JSON object");
      }
      const labels = parseLabels(body.labels);
      const runtime = await options.runtime();
      return jsonResponse(
        runtime.label({ ...profile, document: body.document, ...(labels ? { labels } : {}) }),
      );
    }
    case "/lint": {
      const body = await readJsonObject(request);
      const profile = profileInput(body);
      const runtime = await options.runtime();
      return jsonResponse(runtime.lint(profile));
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
