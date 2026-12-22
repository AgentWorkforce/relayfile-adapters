import { MCP_EVENT_SUMMARY_MAX_CHARS } from "./limits.js";
/** Runtime-neutral MCP event contract. No transport, database or mount access. */
export type McpEventRecord = Record<string, unknown>;
export interface McpEventInput {
  workspaceId: string;
  connectionId?: string | null;
  eventType: string;
  /** Optional upstream occurrence time for record-based ingress. */
  timestamp?: string | null;
  /** Provider webhook payload, or the adapter-normalized record for record ingress. */
  payload: McpEventRecord;
  deliveryId?: string | null;
}
export interface McpEventOccurrence {
  sourceId: string;
  /** Summary was shortened by the adapter. */
  summaryTruncated?: boolean;
  /** Detail was shortened or a selected snapshot replaced the full record. */
  detailTruncated?: boolean;
  occurredAt: Date | null;
  match: McpEventRecord;
  /** Thin wake payload before the inbox-specific agent field is added. */
  data: McpEventRecord;
  detail: McpEventRecord;
}
export interface McpEventDefinition {
  name: string;
  description: string;
  delivery: readonly ["webhook"];
  inputSchema: Readonly<McpEventRecord>;
  payloadSchema: Readonly<McpEventRecord>;
}
export interface McpEventFilterRule {
  argument: string;
  resolved?: string;
  fields: readonly string[];
  match?: "equals" | "prefix";
  mode?: "any";
  normalize?: readonly ("trim" | "strip-hash" | "lowercase")[];
  required?: true;
  default?: readonly (string | number | boolean)[];
  aliases?: Readonly<Record<string, readonly string[]>>;
}
export interface McpEventDeclaration {
  providerId: string;
  /** Increment when implementation semantics change without a schema change. */
  revision: number;
  /** Instructions for a consumer reading full detail. */
  nextSteps: string;
  /** Provider webhook families or adapter-normalized source event names. */
  sourceWebhookTypes: readonly string[];
  filters: readonly McpEventFilterRule[];
  /** Boolean fields that a repeated sourceId may raise only from false to true. */
  upgradable?: readonly string[];
  definition: McpEventDefinition;
  parseArguments(raw: McpEventRecord): McpEventRecord;
  normalize(input: McpEventInput): Promise<McpEventOccurrence | null>;
  /** Arguments have been parsed; data may be a stored occurrence for replay. */
  matches(args: McpEventRecord, data: McpEventRecord): boolean;
  summarize(event: McpEventOccurrence): string;
  sourceId(event: McpEventOccurrence): string;
  detail(event: McpEventOccurrence): McpEventRecord;
  payload(event: McpEventOccurrence, agent: string): McpEventRecord;
}
export interface McpEventCatalogEntry {
  providerId: string;
  revision: number;
  packageName: string;
  nextSteps: string;
  sourceWebhookTypes: readonly string[];
  filters: readonly McpEventFilterRule[];
  /** Boolean fields that a repeated sourceId may raise only from false to true. */
  upgradable?: readonly string[];
  definition: McpEventDefinition;
}
export function defineMcpEvent(
  input: Omit<
    McpEventDeclaration,
    "summarize" | "sourceId" | "detail" | "payload"
  >,
): McpEventDeclaration {
  return {
    ...input,
    normalize: async (source) => {
      const event = await input.normalize(source);
      if (!event) return null;
      const record = event.detail.record;
      const recordTruncated = record && typeof record === "object" && !Array.isArray(record)
        && (record as McpEventRecord).truncated === true;
      return { ...event, detailTruncated: event.detailTruncated === true || event.detail.truncated === true || Boolean(recordTruncated) };
    },
    summarize: (event) => shortSummary(String(event.data.summary ?? "")),
    sourceId: (event) => event.sourceId,
    detail: (event) => event.detail,
    payload: (event, agent) => ({
      ...event.data,
      summary: shortSummary(String(event.data.summary ?? "")),
      agent,
    }),
  };
}
export function shortSummaryWithTruncation(value: string): { summary: string; truncated: boolean } {
  const flat = value.replace(/\s+/g, " ").trim();
  return {
    summary: truncateEventText(flat, MCP_EVENT_SUMMARY_MAX_CHARS),
    truncated: flat.length > MCP_EVENT_SUMMARY_MAX_CHARS,
  };
}
export function shortSummary(value: string): string {
  return shortSummaryWithTruncation(value).summary;
}
/** Deterministic JSON for JSON-compatible provider payloads. */
export function canonicalEventJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalEventJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as McpEventRecord;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalEventJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
/** Matches existing cloud source IDs; Web Crypto works in Node and Workers. */
export async function eventHash(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Bound UTF-16 storage length without introducing a lone surrogate. */
export function truncateEventText(value: string, maxLength: number): string {
  if (!Number.isSafeInteger(maxLength) || maxLength < 1)
    throw new Error("maxLength must be a positive integer");
  if (value.length <= maxLength) return value;
  let cut = value.slice(0, maxLength - 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}…`;
}
