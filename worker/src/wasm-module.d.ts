/** A `.wasm` import under Wrangler's CompiledWasm rule is a compiled
 * WebAssembly.Module. */
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
