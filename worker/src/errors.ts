/**
 * The hosted API's error model (kaleidl/kaleidl-ts#127): the uniform
 * JSON error envelope — `{ "error": { "code": "KALEIDL_*", "message": "..." } }` —
 * and the mapping from the failures the runtime raises to the wire codes
 * and HTTP statuses.
 *
 * The codes follow the package's Precono profile (kaleidl/kaleidl-ts#107):
 * `KALEIDL_PARSE_ERROR`, `KALEIDL_RESOLUTION_ERROR` and
 * `KALEIDL_SEQUENCE_EXHAUSTED` are the core's own error kinds; the
 * request-level codes (`KALEIDL_INVALID_REQUEST`, `KALEIDL_PAYLOAD_TOO_LARGE`,
 * `KALEIDL_NOT_FOUND`, `KALEIDL_METHOD_NOT_ALLOWED`) belong to the HTTP
 * layer; `KALEIDL_ERROR` is any other failure.
 *
 * The wasm bindings throw their Rust errors as plain strings
 * (`JsValue::from_str`), losing the error kind, so a thrown string is
 * classified by its message — the messages are the same ones the pure
 * TypeScript modules raise (`ParseError` / `ResolutionError` /
 * `SequenceExhaustedError`).
 */
import {
  KaleidlError,
  ParseError,
  ResolutionError,
  SequenceExhaustedError,
} from "../../src/index.js";

/** The `error` object of the uniform error envelope. */
export interface WireError {
  code: string;
  message: string;
}

/** An error the HTTP layer raises itself — it already carries its status
 * and wire code. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = "HttpError";
  }
}

/** A failure the wasm core raised, re-raised with the wire code its
 * context implies (profile loading vs. labeling). */
export class CoreError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "CoreError";
  }
}

export function errorBody(error: WireError): { error: WireError } {
  return { error: { code: error.code, message: error.message } };
}

/** The message of a thrown value: the bindings throw strings, the pure
 * modules throw their typed errors. */
export function messageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

// The core's ParseError messages (kaleidl/src/*.rs, same wording as the
// pure TypeScript loaders in src/index.ts and src/lml.ts).
const PARSE_PATTERNS: readonly RegExp[] = [
  /^Parse failed at offset /,
  /^a YAML realization is a mapping/,
  /^unsupported schema /,
  /^`instances` must be a sequence/,
  /^each instance mapping has exactly/,
  /^instance name must be a non-empty string/,
  /^instance needs name and type/,
  /^instance .* properties must be a mapping/,
  /^YAML profile parse failed/,
  /^compiled profile parse failed/,
  /^unsupported compiled profile schema/,
  /^LML parse tree/,
  /^LML import: the path is empty/,
  /^LML integer /,
  /^unreachable LML value kind/,
];

// The core's ResolutionError messages: a reference, instance or
// template the profile names does not resolve.
const RESOLUTION_PATTERNS: readonly RegExp[] = [
  /references undefined instance/,
  /^duplicate instance name in profile/,
  /realizes unknown model/,
  /^override of instance /,
  /LML import cycle/,
  /references undefined /,
  /declares no context/,
  /has no label template/,
  /^undefined sequence/,
  /references undefined base sequence/,
  /^label style .* references undefined instances/,
  /^template .* uses /,
  /target reference names no labeled element/,
  /cyclic target reference/,
  /^catalog /,
];

// The core's SequenceExhaustedError messages.
const SEQUENCE_PATTERNS: readonly RegExp[] = [
  /^sequence has no characters/,
  /^sequence exhausted at position/,
];

/** The wire code of a message the core threw: parse, resolution or
 * sequence exhaustion by message shape, `fallback` otherwise. */
export function classifyCoreError(message: string, fallback: string): string {
  if (PARSE_PATTERNS.some((pattern) => pattern.test(message))) return "KALEIDL_PARSE_ERROR";
  if (RESOLUTION_PATTERNS.some((pattern) => pattern.test(message))) {
    return "KALEIDL_RESOLUTION_ERROR";
  }
  if (SEQUENCE_PATTERNS.some((pattern) => pattern.test(message))) {
    return "KALEIDL_SEQUENCE_EXHAUSTED";
  }
  return fallback;
}

export interface ClassifiedError {
  status: number;
  code: string;
  message: string;
  headers?: Record<string, string>;
}

/** The HTTP status, wire code, message and extra headers of any thrown
 * value. */
export function classifyError(error: unknown): ClassifiedError {
  if (error instanceof HttpError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      headers: error.headers,
    };
  }
  if (error instanceof CoreError) {
    return { status: 400, code: error.code, message: error.message };
  }
  // wasm-bindgen rethrows the Rust error as a string.
  if (typeof error === "string") {
    return { status: 400, code: classifyCoreError(error, "KALEIDL_ERROR"), message: error };
  }
  if (error instanceof ParseError) {
    return { status: 400, code: "KALEIDL_PARSE_ERROR", message: error.message };
  }
  if (error instanceof ResolutionError) {
    return { status: 400, code: "KALEIDL_RESOLUTION_ERROR", message: error.message };
  }
  if (error instanceof SequenceExhaustedError) {
    return { status: 400, code: "KALEIDL_SEQUENCE_EXHAUSTED", message: error.message };
  }
  if (error instanceof KaleidlError) {
    return { status: 400, code: "KALEIDL_ERROR", message: error.message };
  }
  return { status: 500, code: "KALEIDL_ERROR", message: messageOf(error) };
}
