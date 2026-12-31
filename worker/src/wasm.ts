/**
 * Wiring the wasm-bindgen module to `WasmCore` in the worker
 * (kaleidl/kaleidl-ts#127).
 *
 * `kaleidl_wasm.js` is generated with `wasm-bindgen --target web`; its
 * default export initializes the module. In a Cloudflare Worker the
 * binary arrives as a `WebAssembly.Module` (the CompiledWasm rule on
 * `*.wasm`), so the initializer is handed `{ module_or_path: module }`
 * — the documented single-object form — and never fetches a URL.
 */
import { WasmCore, type WasmPkg } from "../../src/wasm-core.js";

/** The wasm-bindgen `--target web` module surface the worker uses. */
export interface WasmBindings {
  init(module_or_path?: unknown): Promise<unknown>;
  manifest(profile: string, document_json: string, labels_json?: string | null): string;
  manifest_compiled?(
    compiled: string,
    document_json: string,
    labels_json?: string | null,
  ): string;
  compile_profile?(profile_source: string): string;
  compile_profile_with_imports?(
    profile_source: string,
    base_path: string,
    files_json: string,
  ): string;
  lint_document_json?(document_json: string): string;
  label_report_json?(
    profile_source: string,
    document_json: string,
    labels_json?: string | null,
  ): string;
  version(): string;
}

/** The `WasmPkg` `WasmCore.load` expects, over the bindings module. */
export function workerPkg(bindings: WasmBindings): WasmPkg {
  return {
    init: (module_or_path?: unknown) =>
      bindings.init(module_or_path === undefined ? undefined : { module_or_path }),
    manifest: bindings.manifest,
    manifest_compiled: bindings.manifest_compiled,
    compile_profile: bindings.compile_profile,
    compile_profile_with_imports: bindings.compile_profile_with_imports,
    lint_document_json: bindings.lint_document_json,
    label_report_json: bindings.label_report_json,
    version: bindings.version,
  };
}

/** Initializes the wasm core from the bindings module and the wasm
 * module (a `WebAssembly.Module` under Wrangler's CompiledWasm rule, or
 * raw bytes). */
export async function loadWorkerCore(
  bindings: WasmBindings,
  wasmModule: unknown,
): Promise<WasmCore> {
  return WasmCore.load(workerPkg(bindings), wasmModule);
}
