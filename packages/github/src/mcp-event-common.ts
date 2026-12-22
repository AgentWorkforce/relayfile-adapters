import {
  boundedMcpEventDetail,
  EVENT_LIMITS,
  exceededMcpEventDetailLimit,
  eventHash,
  canonicalEventJson,
  shortSummaryWithTruncation,
  truncateEventText,
} from "@relayfile/adapter-core/mcp-events";

// Shared by the GitHub MCP Events (github.pull_request, github.issue and
// github.branch): argument parsing and reading fields of a GitHub webhook.

/** A GitHub webhook after Cloud's normalization (lib/integrations/github-relayfile.ts normalizeWebhook). */
export type GitHubWebhookInput = {
  workspaceId: string;
  /** Caller-supplied event time; for deletions, supply the webhook arrival time. */
  timestamp?: string | null;
  /** `<x-github-event>.<action>`, e.g. pull_request.opened; just the event when it has no action, e.g. push. */
  eventType: string;
  payload: Record<string, unknown>;
  deliveryId?: string | null;
};

/** One webhook as an MCP Event, before it is addressed to an inbox. */
export type GitHubEvent = {
  sourceId: string;
  summaryTruncated?: boolean;
  occurredAt: Date | null;
  /** The thin event payload, without `agent` (added per inbox). Subscription filters read it. */
  data: Record<string, unknown> & { repo: string };
  detail: Record<string, unknown>;
};

/** Refused subscription arguments; the message is shown to the subscriber. */
export class GitHubEventArgumentError extends Error {}

export const SUMMARY_CHARS = 200;
/** Bodies kept in an event's detail; a longer one is cut, and GitHub holds the rest. */
export const REPO_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const ACTION_PATTERN = /^[a-z_]{1,40}$/;

export function refuseUnknownArguments(
  raw: Record<string, unknown>,
  known: readonly string[],
) {
  const unknown = Object.keys(raw).filter((key) => !known.includes(key));
  if (unknown.length)
    throw new GitHubEventArgumentError(`Unknown argument: ${unknown[0]}.`);
}

/** The repo lowercased (GitHub names are case-insensitive), from owner/name or a github.com URL. */
export function parseRepoArgument(value: unknown): string {
  const repo =
    typeof value === "string"
      ? value
          .trim()
          .replace(/^https:\/\/github\.com\//i, "")
          .replace(/\/+$/, "")
      : "";
  if (!REPO_PATTERN.test(repo))
    throw new GitHubEventArgumentError(
      "arguments.repo must be a repository as owner/name.",
    );
  return repo.toLowerCase();
}

/** An issue or pull request number, also accepted as a numeric string. Undefined when omitted. */
export function parseNumberArgument(
  value: unknown,
  name: string,
): number | undefined {
  if (value === undefined || value === null) return undefined;
  const number =
    typeof value === "string" && /^\d{1,10}$/.test(value.trim())
      ? Number(value.trim())
      : value;
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1
  ) {
    throw new GitHubEventArgumentError(
      `arguments.${name} must be a positive integer.`,
    );
  }
  return number;
}

/** GitHub action names, lowercased, deduplicated and sorted. Undefined when omitted. */
export function parseActionsArgument(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 20 ||
    value.some(
      (action) =>
        typeof action !== "string" ||
        !ACTION_PATTERN.test(action.trim().toLowerCase()),
    )
  ) {
    throw new GitHubEventArgumentError(
      "arguments.actions must be a non-empty list of GitHub action names.",
    );
  }
  return [
    ...new Set(
      (value as string[]).map((action) => action.trim().toLowerCase()),
    ),
  ].sort();
}

/** At most `limit` characters. Never cuts an emoji in half: Postgres refuses a lone surrogate in jsonb. */
export const truncate = truncateEventText;

export const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
export const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
export const integer = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : null;
export const id = (value: unknown): string | number | null =>
  typeof value === "string" || integer(value) !== null
    ? (value as string | number)
    : null;
export const body = (value: unknown): string | null =>
  typeof value === "string" ? value : null;
export const login = (value: unknown) => text(record(value)?.login);

/** The webhook's repository as owner/name, or null when it has no usable one. */
export function repoOf(payload: Record<string, unknown>): string | null {
  const repo = text(record(payload.repository)?.full_name);
  return repo && REPO_PATTERN.test(repo) ? repo : null;
}

export const summarize = shortSummaryWithTruncation;

export function timestamp(...values: unknown[]): Date | null {
  for (const value of values) {
    if (typeof value !== "string") continue;
    const at = new Date(value);
    if (!Number.isNaN(at.getTime())) return at;
  }
  return null;
}

/** Reject impossible ISO calendar dates for deletion arrivals without changing other event timing. */
export function deletionTimestamp(value: unknown): Date | null {
  const date = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})/.exec(value) : null;
  if (date) {
    const [, yearText, monthText, dayText] = date;
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    // Validate the written calendar date separately from its timezone: a valid
    // offset can legitimately put the resulting UTC instant on another day.
    const calendar = new Date(0);
    calendar.setUTCFullYear(year, month - 1, day);
    if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
      return null;
    }
  }
  return timestamp(value);
}

/**
 * The GitHub delivery id, so the Nango forward and the direct route dedupe one
 * delivery. Without one, the whole payload is the key: distinct deliveries
 * (two labels added in one second) differ somewhere, and the same delivery
 * through both ingress paths hashes the same.
 */
export async function sourceIdOf(input: GitHubWebhookInput): Promise<string> {
  return input.deliveryId?.trim()
    ? `github:${input.deliveryId.trim()}`
    : `github:${(await eventHash(canonicalEventJson([input.eventType, input.payload]))).slice(0, 40)}`;
}

/** Bound a full GitHub read, prioritizing the primary message before parent context. */
export function boundedGitHubEvent<T extends { detail: Record<string, unknown> }>(
  event: T,
): Omit<T, "detail"> & { detail: Record<string, unknown> } {
  if (!exceededMcpEventDetailLimit(event.detail)) return event;
  const { truncated: previousTruncation, ...selected } = event.detail;
  const bodyTexts: string[] = [];
  for (const key of ["pullRequest", "issue", "review", "comment", "headCommit"]) {
    const value = record(selected[key]);
    if (value) {
      const { body, message, ...metadata } = value;
      for (const text of [body, message]) {
        if (typeof text === "string" && text.length > 0) bodyTexts.push(text);
      }
      // Preserve absence/empty-message evidence without repeating large bodies.
      selected[key] = { ...metadata,
        ...(body === null || body === "" ? { body } : {}),
        ...(message === null || message === "" ? { message } : {}),
      };
    }
  }
  const primary = typeof event.detail.text === "string" ? event.detail.text : null;
  let parentKey: string | undefined;
  let parentBodyKey = "body";
  let parentText: string | null = null;
  for (const key of ["pullRequest", "issue", "headCommit"]) {
    const bodyKey = key === "headCommit" ? "message" : "body";
    const value = record(event.detail[key])?.[bodyKey];
    if (typeof value === "string" && value.length > 0 && value !== primary) {
      parentKey = key;
      parentBodyKey = bodyKey;
      parentText = value;
      break;
    }
  }
  // Only a byte-budget-sized prefix can fit. Avoid concatenating huge raw bodies.
  const primaryLength = primary?.length ?? 0;
  const candidate = primary !== null || parentText !== null
    ? (primary ?? "").slice(0, EVENT_LIMITS.detailBytes)
      + (parentText?.slice(0, Math.max(0, EVENT_LIMITS.detailBytes - primaryLength)) ?? "")
    : null;
  const otherTextLost = bodyTexts.some(text => text !== primary && text !== parentText);
  // Try the deduplicated record before cutting text. A shape change alone is
  // not content loss: every distinct body still lives under text or its parent.
  const detail = boundedMcpEventDetail(candidate, (boundedText) => {
    const value = boundedText ?? "";
    const primaryText = primary === null ? null : value.slice(0, primaryLength);
    const retainedParent = parentText === null ? null : value.slice(primaryLength);
    const contentLost = previousTruncation === true || otherTextLost
      || primaryText !== primary || retainedParent !== parentText;
    return {
      ...selected,
      text: primaryText,
      ...(parentKey && retainedParent ? { [parentKey]: {
        ...record(selected[parentKey]),
        [parentBodyKey]: retainedParent,
      } } : {}),
      ...(contentLost ? { truncated: true } : {}),
    };
  });
  return { ...event, detail };
}
