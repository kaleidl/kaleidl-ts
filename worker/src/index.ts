/**
 * kaleidl hosted API — Cloudflare Worker entry (kaleidl/kaleidl-ts#127).
 *
 * Exports `fetch(request, env)` (the issue's named export) and the
 * Workers module default `{ fetch }`. The wasm core arrives as two
 * Wrangler-resolved modules — the committed `wasm/` build's JS glue and
 * its binary (the CompiledWasm rule turns `*.wasm` into a
 * `WebAssembly.Module`) — and is initialized lazily on the first request
 * that needs it. `/health` and `/openapi.json` answer without it.
 *
 * `worker/wrangler.toml` aliases `rhoella` and `precono` to their
 * browser/edge builds so the bundle carries no Node built-ins.
 */
import initWasm, * as wasm from "../../wasm/kaleidl_wasm.js";
import wasmModule from "../../wasm/kaleidl_wasm_bg.wasm";
import packageJson from "../../package.json" with { type: "json" };
import openapi from "../openapi.json" with { type: "json" };
import { createFetch } from "./app.js";
import { createRuntime, type WorkerRuntime } from "./runtime.js";
import { loadWorkerCore, type WasmBindings } from "./wasm.js";

const bindings: WasmBindings = {
  // The generated wasm-bindgen module ships without a `"type": "module"`
  // package.json, so TypeScript types its default export as the CJS
  // namespace; at runtime it is the initializer.
  init: initWasm as unknown as WasmBindings["init"],
  manifest: wasm.manifest,
  manifest_compiled: wasm.manifest_compiled,
  compile_profile: wasm.compile_profile,
  compile_profile_with_imports: wasm.compile_profile_with_imports,
  lint_document_json: wasm.lint_document_json,
  label_report_json: wasm.label_report_json,
  version: wasm.version,
};

let pending: Promise<WorkerRuntime> | null = null;

/** The runtime, initialized once per isolate; a failed initialization
 * is retried on the next request. */
function runtime(): Promise<WorkerRuntime> {
  pending ??= loadWorkerCore(bindings, wasmModule)
    .then((core) => createRuntime(core))
    .catch((error) => {
      pending = null;
      throw error;
    });
  return pending;
}

const handler = createFetch({ runtime, version: packageJson.version, openapi });

/** The handler as a named export (`fetch(request, env)`). */
export function fetch(request: Request, env?: unknown): Promise<Response> {
  return handler(request, env);
}

export default { fetch };
