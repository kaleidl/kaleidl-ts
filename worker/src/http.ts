/**
 * The hosted API's HTTP primitives (kaleidl/kaleidl-ts#127,
 * kaleidl/kaleidl-ts#154): the 1 MiB body cap, the permissive CORS
 * headers every response carries, the JSON response helpers and the
 * uniform error envelope. Shared by the router (`app.ts`) and the MCP
 * endpoint (`mcp.ts`).
 */
import { classifyError, errorBody, HttpError, messageOf } from "./errors.js";

/** The body cap: 1 MiB (a profile and a document tree fit well inside). */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Sent on every response, including errors and preflights. */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "content-type, mcp-protocol-version, mcp-method, mcp-name, if-none-match",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export function jsonResponse(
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

export function textResponse(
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

export function errorResponse(error: unknown): Response {
  const classified = classifyError(error);
  return jsonResponse(
    errorBody({ code: classified.code, message: classified.message }),
    classified.status,
    "application/json",
    classified.headers ?? {},
  );
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the request body, refusing anything over `MAX_BODY_BYTES`
 * (the Content-Length header first, then the stream itself — the header
 * may be absent or wrong). */
export async function readBody(request: Request): Promise<string> {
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

export async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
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
