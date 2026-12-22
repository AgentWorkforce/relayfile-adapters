/** Shared with the provider-event envelope. Measured in UTF-8 JSON bytes where stated. */
export const EVENT_LIMITS = Object.freeze({
  fieldKeys: 32,
  fieldsBytes: 8192,
  stringBytes: 1024,
  listItems: 64,
  listItemBytes: 256,
  detailBytes: 65536,
});
export const MCP_EVENT_SUMMARY_MAX_CHARS = 200;
export type McpEventFieldValue = string | number | boolean | null | readonly string[];
export type McpEventFields = Readonly<Record<string, McpEventFieldValue>>;
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

/** Never truncate match fields: truncation can change which subscriptions match. */
export function exceededMcpEventFieldLimit(fields: Readonly<Record<string, unknown>>): string | null {
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return "fields: expected an object";
  const values = Object.values(fields);
  if (values.length > EVENT_LIMITS.fieldKeys) return `fields: ${EVENT_LIMITS.fieldKeys} keys`;
  for (const value of values) {
    if (value === null || typeof value === "boolean") continue;
    if (typeof value === "number" && Number.isFinite(value)) continue;
    if (typeof value === "string") {
      if (bytes(value) > EVENT_LIMITS.stringBytes) return `fields: ${EVENT_LIMITS.stringBytes} bytes per string`;
    } else if (Array.isArray(value)) {
      if (value.some(item => typeof item !== "string")) return "fields: lists must contain only strings";
    } else return "fields: values must be scalars or flat string lists";
  }
  // Keep Control's public 413 priority independent of field insertion order:
  // scalar strings, list counts, list items, then the serialized envelope.
  const lists = values.filter((value): value is string[] => Array.isArray(value));
  if (lists.some(value => value.length > EVENT_LIMITS.listItems)) return `fields: ${EVENT_LIMITS.listItems} items per list`;
  if (lists.some(value => value.some(item => bytes(item) > EVENT_LIMITS.listItemBytes))) return `fields: ${EVENT_LIMITS.listItemBytes} bytes per list item`;
  try {
    return bytes(JSON.stringify(fields)) > EVENT_LIMITS.fieldsBytes ? `fields: ${EVENT_LIMITS.fieldsBytes} bytes` : null;
  } catch { return "fields: must be JSON serializable"; }
}
export function exceededMcpEventDetailLimit(detail: unknown): string | null {
  if (detail === undefined) return null;
  try {
    const serialized = JSON.stringify(detail);
    if (serialized === undefined) return "detail: must be JSON serializable";
    return bytes(serialized) > EVENT_LIMITS.detailBytes ? `detail: ${EVENT_LIMITS.detailBytes} bytes` : null;
  } catch { return "detail: must be JSON serializable"; }
}
