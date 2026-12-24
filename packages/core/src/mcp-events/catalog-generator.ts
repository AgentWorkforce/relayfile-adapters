import type { Ajv2020 } from "ajv/dist/2020.js";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describeMissingPackage, isMissingPackage, projectRequires } from "../optional-package.js";
import { EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS } from "./limits.js";
import { findRepoRoot } from "../triggers/catalog-generator.js";
import {
  canonicalEventJson,
  type McpEventCatalogEntry,
  type McpEventDeclaration,
  type McpEventFilterRule,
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
        "@relayfile/docs-to-spec",
      ].includes(pkg.name)
    )
      continue;
    const source = join(packageDir, "src", "mcp-events.ts");
    try {
      await access(source);
    } catch {
      if (pkg.name !== "@relayfile/mcp-events") adaptersWithoutMcpEvents.push(pkg.name);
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
        nextSteps: declaration.nextSteps,
        sourceWebhookTypes: declaration.sourceWebhookTypes,
        filters: declaration.filters,
        ...(declaration.upgradable !== undefined ? { upgradable: declaration.upgradable } : {}),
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
    .update(canonicalEventJson({ catalog, adaptersWithoutMcpEvents, limits: EVENT_LIMITS, summaryMaxChars: MCP_EVENT_SUMMARY_MAX_CHARS }))
    .digest("hex");
  return { catalog, catalogVersion, adaptersWithoutMcpEvents, limits: EVENT_LIMITS, summaryMaxChars: MCP_EVENT_SUMMARY_MAX_CHARS };
}

let schemaValidator: Ajv2020 | undefined;

/**
 * ajv only checks this repository's own event declarations, so it is a
 * devDependency. Loading it on first use keeps `/generate` and the CLI
 * importable without it; `require` keeps validateMcpEventDeclaration sync.
 * It is not an optional peer: npm would then reject (ERESOLVE) projects that
 * use ajv 6. So look here first and then in the calling project.
 */
function getSchemaValidator(): Ajv2020 {
  if (!schemaValidator) {
    const ajv = loadAjv();
    schemaValidator = new ajv.Ajv2020({ strict: false, validateFormats: false });
  }
  return schemaValidator;
}

function loadAjv(): typeof import("ajv/dist/2020.js") {
  let missing: unknown;
  for (const require of [createRequire(import.meta.url), ...projectRequires()]) {
    try {
      return require("ajv/dist/2020.js");
    } catch (error) {
      if (!isMissingPackage(error, "ajv")) {
        throw error;
      }
      missing = error;
    }
  }
  throw describeMissingPackage(missing, "ajv", "ajv@^8.20.0", "Validating MCP event schemas");
}

export function validateMcpEventDeclaration(value: McpEventDeclaration): void {
  if (
    !value ||
    typeof value.providerId !== "string" ||
    !value.providerId ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 1
  )
    throw new Error("Invalid MCP event provider/revision");
  if (
    typeof value.nextSteps !== "string" ||
    !value.nextSteps.trim() ||
    !Array.isArray(value.sourceWebhookTypes) ||
    !value.sourceWebhookTypes.length ||
    value.sourceWebhookTypes.some(type => typeof type !== "string" || !type.trim()) ||
    new Set(value.sourceWebhookTypes).size !== value.sourceWebhookTypes.length
  )
    throw new Error("Invalid MCP event next steps/source webhook types");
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
  const validator = getSchemaValidator();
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
      validator.compile(schema);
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
  if (!Array.isArray(value.filters)) throw new Error(`Missing data filters for ${definition.name}`);
  const inputProperties = definition.inputSchema.properties as Record<string, unknown>;
  for (const rule of value.filters as readonly McpEventFilterRule[]) {
    if (!rule || typeof rule.argument !== "string" || !Object.hasOwn(inputProperties, rule.argument) ||
        !Array.isArray(rule.fields) || !rule.fields.length ||
        rule.fields.some((field: unknown) => typeof field !== "string" || !Object.hasOwn(properties, field)) ||
        (rule.resolved !== undefined && (typeof rule.resolved !== "string" || !rule.resolved)) ||
        (rule.match !== undefined && !["equals", "prefix"].includes(rule.match)) ||
        (rule.mode !== undefined && rule.mode !== "any") ||
        (rule.required !== undefined && rule.required !== true) ||
        (rule.normalize !== undefined && (!Array.isArray(rule.normalize) || rule.normalize.some((step: unknown) => typeof step !== "string" || !["trim", "strip-hash", "lowercase"].includes(step)))) ||
        (rule.default !== undefined && (!Array.isArray(rule.default) || !rule.default.length || rule.default.some((item: unknown) => !["string", "number", "boolean"].includes(typeof item) || (typeof item === "number" && !Number.isFinite(item))))))
      throw new Error(`Invalid data filter for ${definition.name}`);
    if (rule.aliases !== undefined && (!rule.aliases || typeof rule.aliases !== "object" || Array.isArray(rule.aliases) ||
        Object.values(rule.aliases).some(items => !Array.isArray(items) || !items.length || items.some(item => typeof item !== "string"))))
      throw new Error(`Invalid filter aliases for ${definition.name}`);
  }
  if (value.upgradable !== undefined && (!Array.isArray(value.upgradable) ||
      new Set(value.upgradable).size !== value.upgradable.length ||
      value.upgradable.some(field => typeof field !== "string" || (properties[field] as Record<string, unknown> | undefined)?.type !== "boolean")))
    throw new Error(`Upgradable fields must be booleans for ${definition.name}`);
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
  // The aggregate exists in the full workspace; isolated generator fixtures may omit it.
  const registryDir = join(root, "packages/mcp-events");
  let registryPackage: Record<string, unknown> | undefined;
  try {
    registryPackage = JSON.parse(
      await readFile(join(registryDir, "package.json"), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (registryPackage) {
    if (registryPackage.name !== "@relayfile/mcp-events")
      throw new Error("Invalid MCP aggregate package");
    const packages = [...new Set(result.catalog.map(entry => entry.packageName))].sort();
    const dependencyVersions = new Map<string, string>();
    for (const dir of await readdir(join(root, "packages"))) {
      try {
        const pkg = JSON.parse(await readFile(join(root, "packages", dir, "package.json"), "utf8"));
        if (pkg.name && pkg.version) dependencyVersions.set(pkg.name, pkg.version);
      } catch { /* unrelated directory */ }
    }
    registryPackage.dependencies = Object.fromEntries(
      ["@relayfile/adapter-core", ...packages.filter(name => name !== registryPackage.name)].sort().map(name => {
        const version = dependencyVersions.get(name);
        if (!version) throw new Error(`Missing aggregate dependency version: ${name}`);
        return [name, version];
      }),
    );
    files.set(join(registryDir, "package.json"), `${JSON.stringify(registryPackage, null, 2)}\n`);
    files.set(join(registryDir, "src/catalog.generated.ts"),
      `/** Generated by adapter-core mcp-events generate. */\nimport type { McpEventCatalogEntry } from "@relayfile/adapter-core/mcp-events";\nexport const MCP_EVENT_CATALOG = ${JSON.stringify(result.catalog, null, 2)} as const satisfies readonly McpEventCatalogEntry[];\nexport const MCP_EVENT_CATALOG_VERSION = ${JSON.stringify(result.catalogVersion)};\nexport const EVENT_LIMITS = Object.freeze(${JSON.stringify(result.limits, null, 2)} as const);\nexport const MCP_EVENT_SUMMARY_MAX_CHARS = ${result.summaryMaxChars};\n`);
    files.set(join(registryDir, "src/registry.generated.ts"),
      `/** Generated by adapter-core mcp-events generate. */\nimport type { McpEventDeclaration } from "@relayfile/adapter-core/mcp-events";\n` +
      packages.map((name, index) => `import { mcpEvents as provider${index} } from ${JSON.stringify(name === registryPackage.name ? "./mcp-events.js" : name + "/mcp-events")};\n`).join("") +
      `export const MCP_EVENT_DECLARATIONS = [${packages.map((_, index) => `...provider${index}`).join(", ")}] as const satisfies readonly McpEventDeclaration[];\n`);
  }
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
