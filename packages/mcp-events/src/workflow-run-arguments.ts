import { parseGitHubBranchArguments } from "@relayfile/adapter-github/mcp-events";
import type { McpEventFilterRule, McpEventRecord } from "@relayfile/adapter-core/mcp-events";

export const WORKFLOW_CONCLUSIONS = ["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure", "unknown"] as const;
export const WORKFLOW_FILTERS = [
  { argument: "repo", fields: ["repo"], required: true, normalize: ["lowercase"] },
  { argument: "headRepo", fields: ["headRepo"], normalize: ["lowercase"] },
  { argument: "headSha", fields: ["headSha"] },
  { argument: "branch", fields: ["branch"] },
  { argument: "branchPrefix", fields: ["branch"], match: "prefix" },
  { argument: "workflowId", fields: ["workflowId"] },
  { argument: "runId", fields: ["runId"] },
  { argument: "runAttempt", fields: ["runAttempt"] },
  { argument: "conclusions", fields: ["conclusion"], mode: "any" },
] as const satisfies readonly McpEventFilterRule[];

/** Canonical decimal IDs retain precision when GitHub sends an integer as text. */
export function workflowId(value: unknown): string | null {
  if (typeof value === "number") return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value) ? value : null;
}
export function workflowAttempt(value: unknown): number | null {
  const number = typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value;
  return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? number : null;
}
export function workflowSha(value: unknown): string | null {
  return typeof value === "string" && /^[a-fA-F0-9]{40}$/.test(value) ? value.toLowerCase() : null;
}
export function workflowRepo(value: unknown): string | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(value)) return null;
  return value.toLowerCase();
}
export function parseWorkflowRunArguments(raw: McpEventRecord): McpEventRecord {
  const keys = WORKFLOW_FILTERS.map(rule => rule.argument as string);
  for (const key of Object.keys(raw)) if (!keys.includes(key)) throw new TypeError(`Unknown argument: ${key}`);
  // Reuse the existing GitHub repository and branch subscription conventions.
  const branchArgs = parseGitHubBranchArguments({ repo: raw.repo, branch: raw.branch, branchPrefix: raw.branchPrefix });
  const args: McpEventRecord = { ...branchArgs };
  for (const key of ["branch", "branchPrefix"]) {
    if (typeof args[key] === "string" && new TextEncoder().encode(args[key]).length > 1024) throw new TypeError(`${key} is too long`);
  }
  if (raw.headRepo != null) args.headRepo = parseGitHubBranchArguments({ repo: raw.headRepo }).repo;
  if (raw.headSha != null) {
    const sha = workflowSha(typeof raw.headSha === "string" ? raw.headSha.trim() : raw.headSha);
    if (!sha) throw new TypeError("headSha must be a full 40-character hexadecimal SHA");
    args.headSha = sha;
  }
  for (const key of ["workflowId", "runId"]) {
    if (raw[key] == null) continue;
    const value = workflowId(raw[key]);
    if (value === null) throw new TypeError(`${key} must be a positive decimal ID`);
    args[key] = value;
  }
  if (raw.runAttempt != null) {
    const attempt = workflowAttempt(raw.runAttempt);
    if (attempt === null || args.runId === undefined) throw new TypeError("runAttempt requires runId and a positive safe integer");
    args.runAttempt = attempt;
  }
  if (raw.conclusions != null) {
    if (!Array.isArray(raw.conclusions) || raw.conclusions.length < 1 || raw.conclusions.length > 20) throw new TypeError("conclusions must contain 1–20 outcomes");
    const conclusions = raw.conclusions.map(value => typeof value === "string" ? value.trim().toLowerCase() : "");
    if (conclusions.some(value => !(WORKFLOW_CONCLUSIONS as readonly string[]).includes(value))) throw new TypeError("Unknown conclusion");
    args.conclusions = [...new Set(conclusions)].sort();
  }
  return args;
}

/** Reference matcher independent of the generated data-rule evaluator. */
export function matchesWorkflowRun(args: McpEventRecord, data: McpEventRecord): boolean {
  if (Object.keys(args).some(key => !WORKFLOW_FILTERS.some(rule => rule.argument === key))) return false;
  if (typeof args.repo !== "string" || typeof data.repo !== "string" || args.repo.toLowerCase() !== data.repo.toLowerCase()) return false;
  for (const key of ["headRepo", "headSha", "branch", "workflowId", "runId", "runAttempt"]) {
    if (args[key] === undefined) continue;
    if (key === "headRepo") {
      if (typeof args[key] !== "string" || typeof data[key] !== "string" || args[key].toLowerCase() !== data[key].toLowerCase()) return false;
    } else if (args[key] !== data[key]) return false;
  }
  if (args.branchPrefix !== undefined && (typeof args.branchPrefix !== "string" || !args.branchPrefix || typeof data.branch !== "string" || !data.branch.startsWith(args.branchPrefix))) return false;
  return args.conclusions === undefined || (Array.isArray(args.conclusions) && args.conclusions.includes(data.conclusion));
}
