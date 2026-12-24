import { describeMissingPackage } from "../optional-package.js";
import { openApiDocumentToServiceSpec } from "./openapi.js";
import { asRecord, parseStructuredText, readSourceText } from "./shared.js";
import type { ServiceSpec } from "./types.js";

export async function loadPostmanSpec(
  location: string,
  cwd = process.cwd()
): Promise<ServiceSpec> {
  // Fail before reading the source when the optional peer is missing.
  const convert = await loadConverter();
  const text = await readSourceText(location, cwd);
  const parsed = parseStructuredText(text, location);
  const collection = asRecord(parsed, "Postman collection");
  const document = asRecord(convert(collection as any), "Converted OpenAPI document");

  return openApiDocumentToServiceSpec(document, {
    sourceKind: "postman",
    sourceLocation: location,
  });
}

async function loadConverter() {
  try {
    return (await import("@scalar/postman-to-openapi")).convert;
  } catch (error) {
    throw describeMissingPackage(
      error,
      "@scalar/postman-to-openapi",
      "@scalar/postman-to-openapi@^0.6.0",
      "Loading a Postman source"
    );
  }
}
