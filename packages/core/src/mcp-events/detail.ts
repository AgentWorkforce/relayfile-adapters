import { EVENT_LIMITS, exceededMcpEventDetailLimit } from "./limits.js";
import type { McpEventRecord } from "./types.js";

/**
 * Bound the complete serialized detail by shortening only its designated text.
 * Renderers must preserve identity, URLs and matching metadata on both paths;
 * the truncated path may omit raw entity/change objects. No metadata is cut.
 */
export function boundedMcpEventDetail<T extends McpEventRecord>(
  text: string | null,
  render: (text: string | null, truncated: boolean) => T,
): T {
  const full = render(text, false);
  if (!exceededMcpEventDetailLimit(full)) return full;
  const empty = render(text === null ? null : "", true);
  const metadataLimit = exceededMcpEventDetailLimit(empty);
  if (metadataLimit) throw new RangeError(`MCP event detail metadata exceeds its budget: ${metadataLimit}`);
  if (text === null) return empty;
  // A literal JSON string cannot fit more UTF-16 units than this byte budget.
  // Bound before materializing code points or rendering candidate prefixes.
  let candidate = text.slice(0, EVENT_LIMITS.detailBytes);
  const last = candidate.charCodeAt(candidate.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) candidate = candidate.slice(0, -1);
  const points = Array.from(candidate);
  let low = 0, high = points.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (exceededMcpEventDetailLimit(render(points.slice(0, mid).join(""), true))) high = mid - 1;
    else low = mid;
  }
  return render(points.slice(0, low).join(""), true);
}
