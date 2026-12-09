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
import { nodeLoaders } from "./node-loaders.js";

export const { loadProfile, loadProfileFile, loadLml, loadLmlFile } = nodeLoaders(
  (spec) => createRequire(import.meta.url).resolve(spec),
);
