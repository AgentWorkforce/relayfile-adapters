import {
  canonicalEventJson,
  matchesMcpEventFilters,
  projectMcpEventFields,
  type McpEventFieldProjection,
  type McpEventProjectionOptions,
  type McpEventFilterRule,
  type McpEventDefinition,
  type McpEventRecord,
} from "@relayfile/adapter-core/mcp-events";
import { MCP_EVENT_CATALOG, MCP_EVENT_CATALOG_VERSION, EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS } from "./catalog.generated.js";
import { MCP_EVENT_DECLARATIONS } from "./registry.generated.js";

export { MCP_EVENT_CATALOG_VERSION, EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS };
export { githubWorkflowRunMcpEvent, normalizeWorkflowRun, parseWorkflowRunArguments, matchesWorkflowRun } from "./mcp-events.js";
export { matchesMcpEventFilters, projectMcpEventFields, exceededMcpEventFieldLimit, exceededMcpEventDetailLimit, boundedMcpEventDetail } from "@relayfile/adapter-core/mcp-events";
export type { McpEventFilterRule, McpEventFieldValue, McpEventFields, McpEventFieldProjection, McpEventProjectionOptions, McpEventRecordRef } from "@relayfile/adapter-core/mcp-events";
export type { McpEventInput, McpEventOccurrence, McpEventRecord } from "@relayfile/adapter-core/mcp-events";

export type RegisteredMcpEventDeclaration = (typeof MCP_EVENT_DECLARATIONS)[number];

export interface McpEventRegistryEntry extends McpEventDefinition {
  readonly providerId: string;
  readonly revision: number;
  readonly packageName: string;
  readonly nextSteps: string;
  readonly sourceWebhookTypes: readonly string[];
  readonly filters: readonly McpEventFilterRule[];
  readonly upgradable?: readonly string[];
  /** The original provider parser: canonical subscription arguments stay stable. */
  parseFilters(input: McpEventRecord): McpEventRecord;
  matches(filters: McpEventRecord, fields: McpEventRecord): boolean;
  /** Transport fields and a truncation flag; full occurrence data/detail stay intact. */
  projectFields(values: McpEventRecord, presentation?: McpEventProjectionOptions): McpEventFieldProjection;
  /** Provider normalization, summary, source identity and full-detail functions. */
  readonly declaration: RegisteredMcpEventDeclaration;
}

const packagesByName = new Map<string, string>(MCP_EVENT_CATALOG.map(entry => [entry.definition.name, entry.packageName]));
for (const declaration of MCP_EVENT_DECLARATIONS) {
  const metadata = MCP_EVENT_CATALOG.find(entry => entry.definition.name === declaration.definition.name);
  if (!metadata || canonicalEventJson({
    providerId: declaration.providerId, revision: declaration.revision,
    nextSteps: declaration.nextSteps, sourceWebhookTypes: declaration.sourceWebhookTypes,
    filters: declaration.filters, upgradable: declaration.upgradable,
    definition: declaration.definition,
  }) !== canonicalEventJson({
    providerId: metadata.providerId, revision: metadata.revision,
    nextSteps: metadata.nextSteps, sourceWebhookTypes: metadata.sourceWebhookTypes,
    filters: metadata.filters, upgradable: "upgradable" in metadata ? metadata.upgradable : undefined,
    definition: metadata.definition,
  })) throw new Error(`MCP dependency does not match registry snapshot: ${declaration.definition.name}`);
}
const entries: readonly McpEventRegistryEntry[] = Object.freeze(
  MCP_EVENT_DECLARATIONS.map((declaration) => Object.freeze({
    ...declaration.definition,
    providerId: declaration.providerId,
    revision: declaration.revision,
    packageName: packagesByName.get(declaration.definition.name) ?? "",
    nextSteps: declaration.nextSteps,
    sourceWebhookTypes: Object.freeze([...declaration.sourceWebhookTypes]),
    filters: declaration.filters,
    ...(declaration.upgradable !== undefined ? { upgradable: Object.freeze([...declaration.upgradable]) } : {}),
    parseFilters: declaration.parseArguments,
    matches: (filters: McpEventRecord, fields: McpEventRecord) => matchesMcpEventFilters({ filters: declaration.filters }, filters, fields),
    projectFields: (values: McpEventRecord, presentation?: McpEventProjectionOptions) => projectMcpEventFields(declaration, values, presentation),
    declaration,
  })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
);
const byName = new Map(entries.map((entry) => [entry.name, entry]));
const discovery = Object.freeze(entries.map(({ declaration, parseFilters, matches, projectFields, ...metadata }) => Object.freeze(metadata)));
if (byName.size !== entries.length) throw new Error("Duplicate MCP event name");
if (entries.length !== MCP_EVENT_CATALOG.length || entries.some(entry => !entry.packageName))
  throw new Error("MCP event registry does not match its generated catalogue");

/** One dependency and one import for discovery, filtering and normalization. */
export const MCP_EVENT_REGISTRY = Object.freeze({
  catalogVersion: MCP_EVENT_CATALOG_VERSION,
  list: (): readonly McpEventRegistryEntry[] => entries,
  get: (eventName: string): McpEventRegistryEntry | undefined => byName.get(eventName),
  /** JSON-compatible discovery envelope: version and provider metadata together. */
  envelope: () => ({ catalogVersion: MCP_EVENT_CATALOG_VERSION, events: discovery, limits: EVENT_LIMITS, summaryMaxChars: MCP_EVENT_SUMMARY_MAX_CHARS }),
});
