import { Ajv2020 } from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { findRepoRoot } from "../triggers/catalog-generator.js";
import {
  canonicalEventJson,
  type McpEventCatalogEntry,
  type McpEventDeclaration,
} from "./types.js";

export async function generateMcpEventCatalog(repoRoot?: string) {
  const root = repoRoot ? resolve(repoRoot) : await findRepoRoot();
  const catalog: McpEventCatalogEntry[] = [];
  const adaptersWithoutMcpEvents: string[] = [];
  const names = new Set<string>();
  for (const dir of (await readdir(join(root, "packages"))).sort()) {
    const packageDir = join(root, "packages", dir);
    let pkg: { name?: string };
    try {
      pkg = JSON.parse(
        await readFile(join(packageDir, "package.json"), "utf8"),
      );
    } catch {
      continue;
    }
    if (
      !pkg.name?.startsWith("@relayfile/") ||
      [
        "@relayfile/adapter-core",
        "@relayfile/webhook-server",
        "@relayfile/relay-helpers",
      ].includes(pkg.name)
    )
      continue;
    const source = join(packageDir, "src", "mcp-events.ts");
    try {
      await access(source);
    } catch {
      adaptersWithoutMcpEvents.push(pkg.name);
      continue;
    }
    let built: string | undefined;
    for (const candidate of [
      join(packageDir, "dist", "mcp-events.js"),
      join(packageDir, "dist", "src", "mcp-events.js"),
    ]) {
      try {
        await access(candidate);
        built = candidate;
        break;
      } catch {
        /* try next */
      }
    }
    if (!built)
      throw new Error(
        `Build ${pkg.name} before generating MCP events (missing dist/mcp-events.js)`,
      );
    const module = await import(pathToFileURL(built).href);
    if (!Array.isArray(module.mcpEvents) || !module.mcpEvents.length)
      throw new Error(`${source} must export non-empty mcpEvents`);
    for (const declaration of module.mcpEvents as McpEventDeclaration[]) {
      validateMcpEventDeclaration(declaration);
      if (names.has(declaration.definition.name))
        throw new Error(`Duplicate MCP event: ${declaration.definition.name}`);
      names.add(declaration.definition.name);
      catalog.push({
        providerId: declaration.providerId,
        revision: declaration.revision,
        packageName: pkg.name,
        definition: declaration.definition,
      });
    }
  }
  catalog.sort((a, b) =>
    a.definition.name < b.definition.name
      ? -1
      : a.definition.name > b.definition.name
        ? 1
        : 0,
  );
  const catalogVersion = createHash("sha256")
    .update(canonicalEventJson({ catalog, adaptersWithoutMcpEvents }))
    .digest("hex");
  return { catalog, catalogVersion, adaptersWithoutMcpEvents };
}

const schemaValidator = new Ajv2020({ strict: false, validateFormats: false });

export function validateMcpEventDeclaration(value: McpEventDeclaration): void {
  if (
    !value ||
    typeof value.providerId !== "string" ||
    !value.providerId ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1
  )
    throw new Error("Invalid MCP event provider/revision");
  const definition = value.definition;
  if (
    !definition ||
    typeof definition.name !== "string" ||
    !definition.name.startsWith(`${value.providerId}.`) ||
    typeof definition.description !== "string" ||
    !definition.description ||
    definition.description.length > 400
  )
    throw new Error("Invalid MCP event name/description");
  if (JSON.stringify(definition.delivery) !== '["webhook"]')
    throw new Error(`Invalid delivery for ${definition.name}`);
  for (const schema of [definition.inputSchema, definition.payloadSchema]) {
    if (
      !schema ||
      schema.type !== "object" ||
      !schema.properties ||
      typeof schema.properties !== "object" ||
      Array.isArray(schema.properties)
    )
      throw new Error(`Invalid object schema for ${definition.name}`);
    try {
      schemaValidator.compile(schema);
    } catch (error) {
      throw new Error(
        `Invalid JSON Schema for ${definition.name}: ${String(error)}`,
      );
    }
  }
  const properties = definition.payloadSchema.properties as Record<
    string,
    unknown
  >;
  const required = definition.payloadSchema.required;
  for (const key of ["agent", "summary"]) {
    const property = properties[key] as Record<string, unknown> | undefined;
    if (
      !property ||
      property.type !== "string" ||
      !Array.isArray(required) ||
      !required.includes(key)
    )
      throw new Error(
        `Payload must require string ${key} for ${definition.name}`,
      );
  }
  const summary = properties.summary as Record<string, unknown>;
  if (
    typeof summary.maxLength !== "number" ||
    !Number.isSafeInteger(summary.maxLength) ||
    summary.maxLength < 1 ||
    summary.maxLength > 200
  )
    throw new Error(
      `Payload summary must be bounded to 200 characters for ${definition.name}`,
    );
  for (const method of [
    "parseArguments",
    "normalize",
    "matches",
    "summarize",
    "sourceId",
    "detail",
    "payload",
  ] as const) {
    if (typeof value[method] !== "function")
      throw new Error(`Missing ${method} on ${definition.name}`);
  }
}
export async function writeMcpEventCatalog(
  options: { repoRoot?: string; check?: boolean } = {},
) {
  const root = options.repoRoot
    ? resolve(options.repoRoot)
    : await findRepoRoot();
  const result = await generateMcpEventCatalog(root);
  const base = join(root, "packages/core/src/mcp-events");
  const files = new Map([
    [
      join(base, "catalog.generated.json"),
      `${JSON.stringify(result, null, 2)}\n`,
    ],
    [
      join(base, "catalog.generated.ts"),
      `/** Generated by adapter-core mcp-events generate. */\nimport type { McpEventCatalogEntry } from "./types.js";\nexport const MCP_EVENT_CATALOG = ${JSON.stringify(result.catalog, null, 2)} as const satisfies readonly McpEventCatalogEntry[];\nexport const MCP_EVENT_CATALOG_VERSION = ${JSON.stringify(result.catalogVersion)};\nexport const ADAPTERS_WITHOUT_MCP_EVENTS = ${JSON.stringify(result.adaptersWithoutMcpEvents, null, 2)} as const;\n`,
    ],
  ]);
  for (const [path, expected] of files) {
    if (options.check) {
      let actual: string | undefined;
      try {
        actual = await readFile(path, "utf8");
      } catch {
        /* missing is drift */
      }
      if (actual !== expected)
        throw new Error(
          `MCP event catalog is out of sync: ${relative(root, path)}. Run adapter-core mcp-events generate after building adapters.`,
        );
    } else {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, expected);
    }
  }
  return result;
}
