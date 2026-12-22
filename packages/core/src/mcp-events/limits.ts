import type { McpEventFilterRule } from "./types.js";

/** Shared with the provider-event envelope. Measured in UTF-8 JSON bytes where stated. */
export const EVENT_LIMITS = Object.freeze({
  fieldKeys: 32,
  fieldsBytes: 8192,
  stringBytes: 1024,
  listItems: 128,
  listItemBytes: 256,
  detailBytes: 65536,
  recordRefUrlChars: 4096,
  jsonDepth: 64,
});
export const MCP_EVENT_SUMMARY_MAX_CHARS = 200;
export type McpEventFieldValue = string | number | boolean | null | readonly string[];
export type McpEventFields = Readonly<Record<string, McpEventFieldValue>>;
export interface McpEventRecordRef {
  readonly id?: string;
  readonly url?: string;
  readonly path?: string;
}
export interface McpEventProjectionOptions {
  readonly summaryTruncated?: boolean;
  readonly detailTruncated?: boolean;
  readonly recordRef?: McpEventRecordRef;
}
export interface McpEventFieldProjection {
  fields: McpEventFields;
  /** Projected reference when supplied; ids and paths are never cut or omitted. */
  recordRef?: McpEventRecordRef;
  /** Send true at the envelope root, omit when false; detail markers also remain inside detail. */
  truncated: boolean;
}
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;
// UTF-8 needs at least one byte per UTF-16 unit. Avoid encoding huge values
// merely to establish that they exceed a small transport quota.
const exceedsBytes = (value: string, limit: number) => value.length > limit || bytes(value) > limit;

/**
 * Project normalized data to envelope fields without changing matching values.
 * Envelope-owned agent/summary/text stay outside fields. Full data and detail
 * remain with the caller; over-length display strings are omitted, never cut.
 * Hosts retain schema validation before applying these quota checks.
 */
export function projectMcpEventFields(
  entry: { readonly filters: readonly McpEventFilterRule[] },
  values: Readonly<Record<string, unknown>>,
  presentation: McpEventProjectionOptions = {},
): McpEventFieldProjection {
  // Reserved wire metadata is a shape error (400), not an over-limit field
  // (413) or evidence that the provider summary/detail was shortened.
  if (Object.hasOwn(values, "truncated")) throw new TypeError("fields: truncated is reserved");
  const matching = new Set(entry.filters.flatMap(rule => [...rule.fields]));
  const fields: Record<string, unknown> = Object.create(null);
  let truncated = presentation.summaryTruncated === true || presentation.detailTruncated === true;
  for (const [key, value] of Object.entries(values)) {
    if (!matching.has(key)) {
      if (["agent", "summary", "text"].includes(key)) continue;
      if (typeof value === "string" && exceedsBytes(value, EVENT_LIMITS.stringBytes)) {
        truncated = true;
        continue;
      }
    }
    fields[key] = value;
  }
  const limit = exceededMcpEventFieldLimit(fields);
  if (limit) throw new RangeError(limit);
  let recordRef: McpEventRecordRef | undefined;
  if (presentation.recordRef !== undefined) {
    const { url, ...identity } = presentation.recordRef;
    // Match Control's string.max(4096): UTF-16 units, not encoded URL bytes.
    if (typeof url === "string" && url.length > EVENT_LIMITS.recordRefUrlChars) {
      recordRef = identity;
      truncated = true;
    } else recordRef = { ...presentation.recordRef };
  }
  return { fields: fields as McpEventFields, ...(recordRef !== undefined ? { recordRef } : {}), truncated };
}

/** Never truncate match fields: truncation can change which subscriptions match. */
export function exceededMcpEventFieldLimit(fields: Readonly<Record<string, unknown>>): string | null {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return "fields: expected an object";
  const values = Object.values(fields);
  if (values.length > EVENT_LIMITS.fieldKeys) return `fields: ${EVENT_LIMITS.fieldKeys} keys`;
  for (const value of values) {
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isFinite(value)) continue;
    if (typeof value === "string") {
      if (exceedsBytes(value, EVENT_LIMITS.stringBytes)) return `fields: ${EVENT_LIMITS.stringBytes} bytes per string`;
    } else if (Array.isArray(value)) {
      if (value.some(item => typeof item !== "string")) return "fields: lists must contain only strings";
    } else return "fields: values must be scalars or flat string lists";
  }
  // Keep Control's public 413 priority independent of field insertion order:
  // scalar strings, list counts, list items, then the serialized envelope.
  const lists = values.filter((value): value is string[] => Array.isArray(value));
  if (lists.some(value => value.length > EVENT_LIMITS.listItems)) return `fields: ${EVENT_LIMITS.listItems} items per list`;
  if (lists.some(value => value.some(item => exceedsBytes(item, EVENT_LIMITS.listItemBytes)))) return `fields: ${EVENT_LIMITS.listItemBytes} bytes per list item`;
  try {
    return exceedsBytes(JSON.stringify(fields), EVENT_LIMITS.fieldsBytes) ? `fields: ${EVENT_LIMITS.fieldsBytes} bytes` : null;
  } catch { return "fields: must be JSON serializable"; }
}
export function exceededMcpEventDetailLimit(detail: unknown): string | null {
  if (detail === undefined) return null;
  try {
    const serialized = JSON.stringify(detail);
    if (serialized === undefined) return "detail: must be JSON serializable";
    if (exceedsBytes(serialized, EVENT_LIMITS.detailBytes)) return `detail: ${EVENT_LIMITS.detailBytes} bytes`;
    // Inspect the bounded wire value, so cycles/toJSON and huge raw graphs cannot
    // expand this walk. The envelope root consumes level zero; detail starts at one.
    let level: unknown[] = [JSON.parse(serialized)];
    for (let depth = 1; level.length; depth += 1) {
      if (depth > EVENT_LIMITS.jsonDepth) return `detail: ${EVENT_LIMITS.jsonDepth} JSON levels including envelope`;
      level = level.flatMap(value => value && typeof value === "object" ? Object.values(value) : []);
    }
    return null;
  } catch { return "detail: must be JSON serializable"; }
}
