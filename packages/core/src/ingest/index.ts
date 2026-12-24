import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { MappingSpec } from "../spec/types.js";
import { loadOpenApiSpec } from "./openapi.js";
import { loadPostmanSpec } from "./postman.js";
import { loadSampleSpec } from "./sample.js";
import type { ServiceSpec } from "./types.js";

export type DocsServiceSpecLoader = (spec: MappingSpec) => Promise<ServiceSpec>;

export interface LoadServiceSpecOptions {
  /**
   * Resolves a mapping with `source.docs`. Pass `loadDocsServiceSpec` from
   * `@relayfile/docs-to-spec` to skip the by-name lookup below.
   */
  loadDocsServiceSpec?: DocsServiceSpecLoader;
}

export async function loadServiceSpecFromMapping(
  spec: MappingSpec,
  cwd = process.cwd(),
  options: LoadServiceSpecOptions = {}
): Promise<ServiceSpec> {
  if (spec.adapter.source.openapi) {
    return loadOpenApiSpec(spec.adapter.source.openapi, cwd);
  }
  if (spec.adapter.source.postman) {
    return loadPostmanSpec(spec.adapter.source.postman, cwd);
  }
  if (spec.adapter.source.samples) {
    return loadSampleSpec(spec.adapter.source.samples, cwd);
  }
  if (spec.adapter.source.docs) {
    const load = options.loadDocsServiceSpec ?? (await findDocsServiceSpecLoader(cwd));
    return load(spec);
  }

  throw new Error("Mapping spec does not define a supported source");
}

const DOCS_TO_SPEC_PACKAGE = "@relayfile/docs-to-spec";

interface DocsToSpecModule {
  loadDocsServiceSpec: DocsServiceSpecLoader;
}

/**
 * Crawling documentation needs an HTML parser and an LLM, so it lives in its own
 * package. That package depends on this one, so this one cannot declare it and
 * finds it by name at call time, only for mappings that declare `source.docs`.
 *
 * Strict resolvers (pnpm, Yarn Plug'n'Play) only let a package import what it
 * declares, so after trying from here the lookup falls back to the project that
 * owns the mapping and then to the working directory.
 */
async function findDocsServiceSpecLoader(cwd: string): Promise<DocsServiceSpecLoader> {
  const attempts: Array<() => Promise<unknown>> = [
    () => import(DOCS_TO_SPEC_PACKAGE),
    ...[...new Set([resolve(cwd), process.cwd()])].map(
      (dir) => () => importFromProject(DOCS_TO_SPEC_PACKAGE, dir)
    ),
  ];

  let missing: unknown;
  for (const attempt of attempts) {
    try {
      return ((await attempt()) as DocsToSpecModule).loadDocsServiceSpec;
    } catch (error) {
      if (!isModuleNotFound(error, DOCS_TO_SPEC_PACKAGE)) {
        throw error;
      }
      missing = error;
    }
  }

  throw new Error(
    `This mapping uses source.docs, which needs the ${DOCS_TO_SPEC_PACKAGE} package. ` +
      `Install it alongside @relayfile/adapter-core: npm install ${DOCS_TO_SPEC_PACKAGE}`,
    { cause: missing }
  );
}

function importFromProject(specifier: string, dir: string): Promise<unknown> {
  const resolved = createRequire(join(dir, "noop.js")).resolve(specifier);
  return import(pathToFileURL(resolved).href);
}

function isModuleNotFound(error: unknown, specifier: string): boolean {
  if (!(error instanceof Error) || !error.message.includes(specifier)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

export * from "./types.js";
export * from "./openapi.js";
export * from "./postman.js";
export * from "./sample.js";
export * from "../spec/parser.js";
