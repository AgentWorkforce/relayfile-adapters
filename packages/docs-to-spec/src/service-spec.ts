import type { MappingSpec, ServiceSpec } from "@relayfile/adapter-core";
import { openApiDocumentToServiceSpec } from "@relayfile/adapter-core/ingest";
import { DocsCrawler } from "./crawler.js";
import { APIExtractor } from "./extractor.js";
import { SpecGenerator } from "./generator.js";

/**
 * Resolve a mapping whose `adapter.source.docs` points at documentation pages:
 * crawl them, extract the API with the configured LLM, and return a service spec.
 * adapter-core's `loadServiceSpecFromMapping` calls this for docs-backed mappings.
 */
export async function loadDocsServiceSpec(spec: MappingSpec): Promise<ServiceSpec> {
  const docsSource = spec.adapter.source.docs;
  if (!docsSource) {
    throw new Error("Mapping spec does not define adapter.source.docs");
  }

  const pages = await new DocsCrawler(docsSource).crawl();
  const extracted = await new APIExtractor(spec.adapter.source.llm).extract(pages);
  const document = new SpecGenerator().generateDocument(extracted, {
    apiName: spec.adapter.name,
    apiVersion: spec.adapter.version,
    docsSource,
    sync: spec.adapter.source.sync,
    llm: spec.adapter.source.llm,
  });
  return openApiDocumentToServiceSpec(document, {
    sourceKind: "docs",
    sourceLocation: docsSource.url,
  });
}
