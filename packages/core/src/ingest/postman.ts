import { pathToFileURL } from "node:url";
import { describeMissingPackage, isMissingPackage, projectRequires } from "../optional-package.js";
import { openApiDocumentToServiceSpec } from "./openapi.js";
import { asRecord, parseStructuredText, readSourceText } from "./shared.js";
import type { ServiceSpec } from "./types.js";

export async function loadPostmanSpec(
  location: string,
  cwd = process.cwd()
): Promise<ServiceSpec> {
  // Fail before reading the source when the optional peer is missing.
  const convert = await loadConverter(cwd);
  const text = await readSourceText(location, cwd);
  const parsed = parseStructuredText(text, location);
  const collection = asRecord(parsed, "Postman collection");
  const document = asRecord(convert(collection as any), "Converted OpenAPI document");

  return openApiDocumentToServiceSpec(document, {
    sourceKind: "postman",
    sourceLocation: location,
  });
}

const CONVERTER_PACKAGE = "@scalar/postman-to-openapi";
type ConverterModule = typeof import("@scalar/postman-to-openapi");

async function loadConverter(cwd: string): Promise<ConverterModule["convert"]> {
  const attempts: Array<() => Promise<ConverterModule>> = [
    () => import("@scalar/postman-to-openapi"),
    ...projectRequires(cwd).map(
      (require) => async () => import(pathToFileURL(require.resolve(CONVERTER_PACKAGE)).href)
    ),
  ];
  let missing: unknown;
  for (const attempt of attempts) {
    try {
      return (await attempt()).convert;
    } catch (error) {
      if (!isMissingPackage(error, CONVERTER_PACKAGE)) {
        throw error;
      }
      missing = error;
    }
  }
  throw describeMissingPackage(
    missing,
    CONVERTER_PACKAGE,
    `${CONVERTER_PACKAGE}@^0.6.0`,
    "Loading a Postman source"
  );
}
