/**
 * kaleidl LSP entry (CJS build): the twin of lsp.ts. The emitted file is
 * CommonJS, so the bare-specifier resolver is the real `require` —
 * import.meta cannot appear here, and the server itself lives in
 * lsp-core.ts / lsp-server.ts. The ESM build excludes this file.
 */
import { useNodeCldrData } from "rhoella/node";
import { artifactsPath } from "rhoella-cldr";
import { nodeLoaders } from "./node-loaders.js";
import { loadProfileTextWith, type LoadedProfile } from "./lsp-core.js";

useNodeCldrData(artifactsPath());

const loaders = nodeLoaders((spec) => require.resolve(spec));

export const { loadLml, loadLmlWithBase } = loaders;

/** Loads the profile an LML document realizes, resolving its
 * `import "path"` directives relative to `dir` when known: `{ profile,
 * error }` — the profile on success, otherwise the raw error. */
export function loadProfileText(text: string, dir?: string): Promise<LoadedProfile> {
  return loadProfileTextWith(loaders, text, dir);
}

export * from "./lsp-core.js";
export * from "./lsp-server.js";
