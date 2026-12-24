import type { MappingSpec } from "../spec/types.js";
import { loadOpenApiSpec } from "./openapi.js";
import { loadPostmanSpec } from "./postman.js";
import { loadSampleSpec } from "./sample.js";
import type { ServiceSpec } from "./types.js";

export async function loadServiceSpecFromMapping(
  spec: MappingSpec,
  cwd = process.cwd()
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
    return (await loadDocsToSpec()).loadDocsServiceSpec(spec);
  }

  throw new Error("Mapping spec does not define a supported source");
}

const DOCS_TO_SPEC_PACKAGE = "@relayfile/docs-to-spec";

interface DocsToSpecModule {
  loadDocsServiceSpec(spec: MappingSpec): Promise<ServiceSpec>;
}

/**
 * Crawling documentation needs an HTML parser and an LLM, so it lives in its own
 * package. It depends on this one, so it is resolved by name at call time, only
 * for mappings that declare `source.docs`.
 */
async function loadDocsToSpec(): Promise<DocsToSpecModule> {
  try {
    return (await import(DOCS_TO_SPEC_PACKAGE)) as DocsToSpecModule;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (
      code === "ERR_MODULE_NOT_FOUND" &&
      error instanceof Error &&
      error.message.includes(DOCS_TO_SPEC_PACKAGE)
    ) {
      throw new Error(
        `This mapping uses source.docs, which needs the ${DOCS_TO_SPEC_PACKAGE} package. ` +
          `Install it alongside @relayfile/adapter-core: npm install ${DOCS_TO_SPEC_PACKAGE}`,
        { cause: error }
      );
    }
    throw error;
  }
}

export * from "./types.js";
export * from "./openapi.js";
export * from "./postman.js";
export * from "./sample.js";
export * from "../spec/parser.js";
