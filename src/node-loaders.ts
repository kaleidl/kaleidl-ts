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
import {
  loadProfile as loadYamlProfile,
  logProfileLoaded,
  ParseError,
  Profile,
  validateProfileEntries,
  type Instance,
} from "./index.js";
import {
  LML_ARTIFACT,
  lmlModuleFromTree,
  profileFromLmlTree,
  type LmlModule,
} from "./lml.js";

export interface NodeLoaders {
  loadProfile(path: string): Promise<Profile>;
  loadProfileFile(path: string): Profile;
  loadLml(source: string): Promise<Profile>;
  loadLmlFile(path: string): Promise<Profile>;
  loadLmlWithBase(source: string, basePath: string): Promise<Profile>;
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
    try {
      return await runtime.parseShape(source, "main");
    } catch (err) {
      // A grammar syntax failure comes back from parsanol as a thrown
      // string; surface it as ParseError so callers see one typed error
      // family (kaleidl/kaleidl-ts#191).
      throw new ParseError(err instanceof Error ? err.message : String(err));
    }
  }

  async function loadLml(source: string): Promise<Profile> {
    return profileFromLmlTree(await lmlParse(source));
  }

  /**
   * The LML module loader (kaleidl/kaleidl-rs#87): imports resolve
   * relative to the importing file's directory, depth-first in file
   * order; a diamond loads once; a cycle is an error; an `override`
   * replaces the same-named instance at its position (same type
   * required) and an unmarked duplicate is refused. Mirrors the Rust
   * core's `LmlLoader`.
   */
  class LmlLoader {
    private instances: Instance[] = [];
    private origins: string[] = [];
    private index = new Map<string, number>();
    private loaded = new Set<string>();
    private stack: string[] = [];

    async loadFile(pathName: string): Promise<void> {
      let canonical: string;
      try {
        canonical = fs.realpathSync(pathName);
      } catch (err: any) {
        throw new ParseError(`cannot read ${pathName}: ${err?.message ?? String(err)}`);
      }
      if (this.stack.includes(canonical)) {
        throw new ParseError(`LML import cycle: ${[...this.stack, canonical].join(" -> ")}`);
      }
      if (this.loaded.has(canonical)) return;
      let source: string;
      try {
        source = fs.readFileSync(canonical, "utf-8");
      } catch (err: any) {
        throw new ParseError(`cannot read ${canonical}: ${err?.message ?? String(err)}`);
      }
      const module = lmlModuleFromTree(await lmlParse(source));
      const dir = path.dirname(canonical);
      this.stack.push(canonical);
      for (const importPath of module.imports) {
        await this.loadFile(path.resolve(dir, importPath));
      }
      this.stack.pop();
      this.merge(module, canonical);
      this.loaded.add(canonical);
    }

    merge(module: LmlModule, origin: string): void {
      for (const decl of module.instances) {
        const name = decl.instance.name;
        if (decl.override) {
          const at = this.index.get(name);
          if (at === undefined) {
            throw new ParseError(
              `override of instance ${JSON.stringify(name)}: no instance of that name is declared (${origin})`,
            );
          }
          const current = this.instances[at];
          if (current.type !== decl.instance.type) {
            throw new ParseError(
              `override of instance ${JSON.stringify(name)} changes its type from ${JSON.stringify(current.type)} to ${JSON.stringify(decl.instance.type)} (${origin})`,
            );
          }
          this.instances[at] = decl.instance;
        } else if (this.index.has(name)) {
          const at = this.index.get(name)!;
          throw new ParseError(
            `duplicate instance name in profile: ${name} (declared in ${this.origins[at]} and ${origin})`,
          );
        } else {
          this.index.set(name, this.instances.length);
          this.instances.push(decl.instance);
          this.origins.push(origin);
        }
      }
    }

    profile(): Profile {
      validateProfileEntries(this.instances);
      const instances: Record<string, Instance> = {};
      for (const entry of this.instances) instances[entry.name] = entry;
      return new Profile(instances);
    }
  }

  async function loadLmlFile(pathName: string): Promise<Profile> {
    const loader = new LmlLoader();
    await loader.loadFile(pathName);
    return loader.profile();
  }

  /** LML source with a base directory its `import` paths resolve from —
   * the string API's form of `loadLmlFile` (kaleidl/kaleidl-rs#87). */
  async function loadLmlWithBase(source: string, basePath: string): Promise<Profile> {
    const module = lmlModuleFromTree(await lmlParse(source));
    const loader = new LmlLoader();
    for (const importPath of module.imports) {
      await loader.loadFile(path.resolve(basePath, importPath));
    }
    loader.merge(module, "<source>");
    return loader.profile();
  }

  // Kaleidl.load_profile / ProfileLoader.load_file: `.yaml` and `.yml`
  // (case-insensitive) take the YAML realization, every other extension
  // takes the LML realization. A successful load emits the profile-load
  // telemetry event on the declared `kaleidl.profile` channel
  // (kaleidl/kaleidl-ts#102).
  async function loadProfileFromPath(pathName: string): Promise<Profile> {
    const extension = path.extname(pathName).toLowerCase();
    const profile =
      extension === ".yaml" || extension === ".yml"
        ? loadYamlProfile(fs.readFileSync(pathName, "utf-8"))
        : await loadLmlFile(pathName);
    logProfileLoaded(pathName, Object.keys(profile.instances).length);
    return profile;
  }

  return {
    loadProfile: loadProfileFromPath,
    loadProfileFile(path: string): Profile {
      return loadYamlProfile(fs.readFileSync(path, "utf-8"));
    },
    loadLml,
    loadLmlFile,
    loadLmlWithBase,
  };
}
