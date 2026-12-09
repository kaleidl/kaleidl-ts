/**
 * Shared node loaders over the pure core, parameterized by the host
 * module system's bare-specifier resolver. The ESM entry (node.ts)
 * injects createRequire(import.meta.url) and the CJS entry (node-cjs.ts)
 * injects the real CommonJS require: import.meta cannot appear in the
 * CJS build, so the resolver cannot live in this shared file.
 *
 * The browser-facing entry is src/index.ts — it must stay platform-free,
 * the same split rhoella-ts uses.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { loadProfile as loadYamlProfile, type Profile } from "./index.js";
import { LML_ARTIFACT, profileFromLmlTree } from "./lml.js";

export interface NodeLoaders {
  loadProfile(path: string): Promise<Profile>;
  loadProfileFile(path: string): Profile;
  loadLml(source: string): Promise<Profile>;
  loadLmlFile(path: string): Promise<Profile>;
}

export function nodeLoaders(resolve: (spec: string) => string): NodeLoaders {
  let lmlRuntime: Promise<any> | null = null;

  async function lmlParse(source: string): Promise<any> {
    if (!lmlRuntime) {
      lmlRuntime = (async () => {
        const { initialize, PargRuntime } = await import("parsanol/browser");
        await initialize(fs.readFileSync(resolve("parsanol/wasm")));
        return new PargRuntime(LML_ARTIFACT);
      })();
    }
    const runtime = await lmlRuntime;
    return runtime.parseShape(source, "main");
  }

  async function loadLml(source: string): Promise<Profile> {
    return profileFromLmlTree(await lmlParse(source));
  }

  // Kaleidl.load_profile / ProfileLoader.load_file: `.yaml` and `.yml`
  // (case-insensitive) take the YAML realization, every other extension
  // takes the LML realization.
  function loadProfileFromPath(pathName: string): Promise<Profile> {
    const extension = path.extname(pathName).toLowerCase();
    if (extension === ".yaml" || extension === ".yml") {
      return Promise.resolve(loadYamlProfile(fs.readFileSync(pathName, "utf-8")));
    }
    return loadLml(fs.readFileSync(pathName, "utf-8"));
  }

  return {
    loadProfile: loadProfileFromPath,
    loadProfileFile(path: string): Profile {
      return loadYamlProfile(fs.readFileSync(path, "utf-8"));
    },
    loadLml,
    loadLmlFile(path: string): Promise<Profile> {
      return loadLml(fs.readFileSync(path, "utf-8"));
    },
  };
}
