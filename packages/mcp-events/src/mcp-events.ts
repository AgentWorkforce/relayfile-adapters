/** Declarations owned locally by the shared package; no aggregate self-import. */
import { githubWorkflowRunMcpEvent } from "./workflow-run.js";
export { githubWorkflowRunMcpEvent, normalizeWorkflowRun, parseWorkflowRunArguments, matchesWorkflowRun, WORKFLOW_RUN_DEFINITION } from "./workflow-run.js";
export const mcpEvents = [githubWorkflowRunMcpEvent] as const;
