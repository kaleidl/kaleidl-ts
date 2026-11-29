/**
 * kaleidl node entry: file-system loaders over the pure core. The
 * browser-facing entry is src/index.ts — it must stay platform-free,
 * the same split rhoella-ts uses.
 */
import * as fs from "node:fs";
import { loadProfile, type Profile } from "./index.js";

export function loadProfileFile(path: string): Profile {
  return loadProfile(fs.readFileSync(path, "utf-8"));
}
