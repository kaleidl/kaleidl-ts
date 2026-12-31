/**
 * kaleidl LSP entry (ESM build, kaleidl/kaleidl-ts#124): the LML language
 * server — the pure core (`lsp-core.ts`), the protocol session and stdio
 * transport (`lsp-server.ts`) — bound to the node profile loaders, so
 * `kaleidl/lsp` carries the server for embedders and the VS Code
 * extension while `kaleidl lsp --stdio` serves the package's CLI.
 *
 * The CJS twin lives in lsp-cjs.ts (the same split as node.ts /
 * node-cjs.ts): import.meta cannot appear in the CJS build, so each module
 * system provides its own bare-specifier resolver.
 */
import { createRequire } from "node:module";
import { useNodeCldrData } from "rhoella/node";
import { artifactsPath } from "rhoella-cldr";
import { nodeLoaders } from "./node-loaders.js";
import { loadProfileTextWith, type LoadedProfile } from "./lsp-core.js";

// Wire the sealed rhoella-cldr package (the CLDR plural tables) into the
// loader, as node.ts does: a profile's plural selectors need it.
useNodeCldrData(artifactsPath());

const loaders = nodeLoaders((spec) => createRequire(import.meta.url).resolve(spec));

export const { loadLml, loadLmlWithBase } = loaders;

/** Loads the profile an LML document realizes, resolving its
 * `import "path"` directives relative to `dir` when known: `{ profile,
 * error }` — the profile on success, otherwise the raw error. */
export function loadProfileText(text: string, dir?: string): Promise<LoadedProfile> {
  return loadProfileTextWith(loaders, text, dir);
}

export * from "./lsp-core.js";
export * from "./lsp-server.js";
