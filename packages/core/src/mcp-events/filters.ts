import type { McpEventFilterRule, McpEventRecord } from "./types.js";

type Scalar = string | number | boolean;
const NORMALIZERS = {
  trim: (value: string) => value.trim(),
  "strip-hash": (value: string) => value.replace(/^#/, ""),
  lowercase: (value: string) => value.toLowerCase(),
};
const own = (record: Readonly<McpEventRecord>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;
function scalars(value: unknown, rule: McpEventFilterRule): Scalar[] {
  return (Array.isArray(value) ? value : [value])
    .filter((item): item is Scalar => ["string", "number", "boolean"].includes(typeof item))
    .map(item => typeof item === "string"
      ? (rule.normalize ?? []).reduce((text, step) => NORMALIZERS[step](text), item) : item)
    .filter(item => item !== "");
}

/** Evaluate canonical, parsed subscription arguments. Parsing owns validity/exclusivity. */
export function matchesMcpEventFilters(
  entry: {
    filters: readonly McpEventFilterRule[];
    /** Escape hatch for a case the data rules cannot express. */
    matches?: (args: McpEventRecord, fields: McpEventRecord) => boolean;
  },
  args: McpEventRecord,
  fields: McpEventRecord,
): boolean {
  if (entry.matches) return entry.matches(args, fields);
  if (Object.keys(args).some(key => !entry.filters.some(rule => rule.argument === key || rule.resolved === key))) return false;
  return entry.filters.every(rule => {
    const argument = (rule.resolved && own(args, rule.resolved)) ?? own(args, rule.argument) ?? rule.default;
    if (argument === undefined) return !rule.required;
    const wanted = scalars(argument, rule);
    const actual = rule.fields.flatMap(field => scalars(own(fields, field), rule))
      .flatMap(value => [value, ...(typeof value === "string" ? own(rule.aliases ?? {}, value) as string[] | undefined ?? [] : [])]);
    return actual.some(value => wanted.some(want => rule.match === "prefix"
      ? typeof value === "string" && typeof want === "string" && value.startsWith(want)
      : value === want));
  });
}
