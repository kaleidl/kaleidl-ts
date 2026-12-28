/**
 * kaleidl node entry (ESM build): file-system loaders over the pure
 * core. The browser-facing entry is src/index.ts — it must stay
 * platform-free.
 *
 * The CJS twin lives in node-cjs.ts: import.meta cannot appear in the
 * CJS build, so each module system provides its own bare-specifier
 * resolver and the loaders themselves live in node-loaders.ts.
 */
import { createRequire } from "node:module";
import { useNodeCldrData } from "rhoella/node";
import { artifactsPath } from "rhoella-cldr";
import { nodeLoaders } from "./node-loaders.js";

// Wire the sealed rhoella-cldr package (the CLDR plural tables) into
// the loader through the data package's own path resolution. Browser
// hosts provide their own reader (rhoella's useCldrData).
useNodeCldrData(artifactsPath());

export const { loadProfile, loadProfileFile, loadLml, loadLmlFile, loadLmlWithBase } = nodeLoaders(
  (spec) => createRequire(import.meta.url).resolve(spec),
);
