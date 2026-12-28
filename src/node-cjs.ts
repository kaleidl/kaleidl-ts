/**
 * kaleidl node entry (CJS build): the twin of node.ts. The emitted
 * file is CommonJS, so the bare-specifier resolver is the real
 * `require` — import.meta cannot appear here, and the loaders live
 * in node-loaders.ts. The ESM build excludes this file.
 */
import { nodeLoaders } from "./node-loaders.js";

export const { loadProfile, loadProfileFile, loadLml, loadLmlFile, loadLmlWithBase } = nodeLoaders(
  (spec) => require.resolve(spec),
);
