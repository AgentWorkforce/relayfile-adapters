import assert from "node:assert/strict";
import test from "node:test";
import {
  EVENT_LIMITS, exceededMcpEventDetailLimit, exceededMcpEventFieldLimit,
  matchesMcpEventFilters, type McpEventInput, type McpEventRecord,
} from "@relayfile/adapter-core/mcp-events";
import { githubWorkflowRunMcpEvent as declaration, normalizeWorkflowRun, parseWorkflowRunArguments as parse, matchesWorkflowRun } from "./workflow-run.js";
import { WORKFLOW_FILTERS } from "./workflow-run-arguments.js";
import { MCP_EVENT_REGISTRY } from "./index.js";

const sha = "0123456789abcdef0123456789abcdef01234567";
const otherSha = "abcdef0123456789abcdef0123456789abcdef01";
const completed = "2026-12-22T18:00:00Z";
const arrival = "2026-12-22T19:00:00Z";
const fixture = (run: McpEventRecord = {}, top: McpEventRecord = {}): McpEventInput => ({
  workspaceId: "workspace", connectionId: "connection", eventType: "workflow_run.completed", timestamp: arrival,
  payload: {
    repository: { id: 42, full_name: "Acme/API" }, action: "completed",
    workflow: { id: 17, name: "Build", path: ".github/workflows/build.yml" },
    workflow_run: {
      id: 12345, workflow_id: 17, run_attempt: 1, run_number: 20,
      head_sha: sha, head_branch: "feature/login", head_repository: { id: 43, full_name: "Contributor/API" },
      status: "completed", conclusion: "failure", event: "pull_request",
      created_at: "2026-12-20T10:00:00Z", run_started_at: "2026-12-22T17:00:00Z", updated_at: completed,
      pull_requests: [], ...run,
    }, ...top,
  },
});
const pr = (number: number, ref = "feature/login") => ({
  number, url: `https://api.github.com/repos/Acme/API/pulls/${number}`,
  head: { sha: otherSha, ref, repo: { id: 43, name: "API", url: "https://api.github.com/repos/Contributor/API" } },
  base: { sha, ref: "main", repo: { id: 42, name: "API", url: "https://api.github.com/repos/Acme/API" } },
});

test("canonical arguments retain repo conventions, full SHA and precision-safe IDs", () => {
  assert.deepEqual(parse({ repo: " https://github.com/Acme/API/ ", headRepo: "Contributor/API", headSha: sha.toUpperCase(), branchPrefix: "refs/heads/feature/*", workflowId: 17, runId: "18446744073709551615", runAttempt: "02", conclusions: ["SUCCESS", " FAILURE ", "failure"] }),
    { repo: "acme/api", headRepo: "contributor/api", headSha: sha, branchPrefix: "feature/", workflowId: "17", runId: "18446744073709551615", runAttempt: 2, conclusions: ["failure", "success"] });
  assert.deepEqual(parse({ repo: "Acme/API", branch: null, headRepo: null, headSha: null, runId: null, runAttempt: null, conclusions: null }), { repo: "acme/api" });
  assert.deepEqual(parse({ repo: "acme/api", branch: " refs/heads/Feature/Login " }), { repo: "acme/api", branch: "Feature/Login" });
});

test("invalid and ambiguous selectors are refused before storage", () => {
  const invalid: McpEventRecord[] = [
    {}, { repo: "bad" }, { repo: "acme/api", extra: true }, { repo: "acme/api", branch: "" },
    { repo: "acme/api", branch: "main", branchPrefix: "main" }, { repo: "acme/api", branch: "ma*in" },
    { repo: "acme/api", branchPrefix: "*" }, { repo: "acme/api", branch: "x".repeat(256) },
    ...["abc", "g".repeat(40), 123].map(headSha => ({ repo: "acme/api", headSha })),
    ...[0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, "001", "1e3", "0", "9".repeat(21), ""].map(runId => ({ repo: "acme/api", runId })),
    ...[0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, "", "1e3"].map(runAttempt => ({ repo: "acme/api", runId: "1", runAttempt })),
    { repo: "acme/api", runAttempt: 1 },
    ...[[], [""], ["failed"], [true], Array(21).fill("failure")].map(conclusions => ({ repo: "acme/api", conclusions })),
  ];
  for (const args of invalid) assert.throws(() => parse(args), JSON.stringify(args));
});

test("abbreviated SHA selectors are refused and conclusions order is canonical", () => {
  for (let length = 7; length < 40; length++) assert.throws(() => parse({ repo: "acme/api", headSha: sha.slice(0, length) }));
  const expected = { repo: "acme/api", conclusions: ["failure", "success", "timed_out"] };
  for (const conclusions of [["timed_out", "success", "failure"], ["success", "failure", "timed_out"], [" FAILURE ", "TIMED_OUT", "success", "failure"]]) {
    assert.deepEqual(parse({ repo: "acme/api", conclusions }), expected);
  }
});

test("discovery, wake and selected detail expose one completed attempt", async () => {
  const input = fixture(), before = structuredClone(input);
  const occurrence = await normalizeWorkflowRun(input);
  assert.ok(occurrence);
  assert.equal(occurrence.occurredAt?.toISOString(), new Date(completed).toISOString());
  assert.equal(occurrence.data.headSha, sha);
  assert.equal(occurrence.data.headRepo, "contributor/api");
  assert.equal(occurrence.data.runId, "12345");
  assert.equal(occurrence.data.workflowId, "17");
  assert.equal(occurrence.recordRef?.id, "github:workflow-run:42:12345:1");
  assert.equal(occurrence.recordRef?.url, "https://github.com/acme/api/actions/runs/12345/attempts/1");
  assert.equal(occurrence.detail.occurredAtSource, "workflow_run.updated_at");
  assert.equal(occurrence.detail.sourceTimestamped, true);
  assert.ok(String(declaration.summarize(occurrence)).trim().length);
  assert.equal(declaration.sourceId(occurrence), occurrence.sourceId);
  assert.equal(declaration.detail(occurrence), occurrence.detail);
  assert.deepEqual(declaration.payload(occurrence, "ci-watch"), { ...occurrence.data, agent: "ci-watch" });
  assert.deepEqual(input, before);
  assert.equal(occurrence.sourceId, "github:e52295c6716e62850326e8a46debe3c859f68f78");
});

test("late attempt 1 after attempt 2 remains a separate immutable record, with no current-attempt judgement", async () => {
  const second = await normalizeWorkflowRun({ ...fixture({ run_attempt: 2 }), deliveryId: "second" });
  assert.ok(second);
  const before = structuredClone(second);
  const first = await normalizeWorkflowRun({ ...fixture({ run_attempt: 1, updated_at: "2026-12-21T18:00:00Z" }), deliveryId: "first" });
  assert.ok(first);
  assert.notEqual(first.sourceId, second.sourceId);
  assert.notEqual(first.recordRef?.id, second.recordRef?.id);
  assert.equal(first.data.runAttempt, 1);
  assert.equal(second.data.runAttempt, 2);
  assert.deepEqual(second, before);
  for (const event of [first, second]) for (const key of ["latest", "current", "isLatest", "isCurrent"]) {
    assert.equal(Object.hasOwn(event.data, key), false);
    assert.equal(Object.hasOwn(event.detail, key), false);
  }
  assert.match(declaration.nextSteps, /not proof of the current or latest/);
});

test("reported run head matches only that SHA, never another ref in dispatch inputs, title or PR associations", async () => {
  const event = await normalizeWorkflowRun(fixture({
    head_sha: sha, event: "workflow_dispatch", inputs: { ref: otherSha },
    display_title: `Check commit ${otherSha}`, pull_requests: [pr(1)],
  }, { inputs: { ref: otherSha } }));
  assert.ok(event);
  assert.equal(event.data.headSha, sha);
  assert.equal((event.detail.run as McpEventRecord).headSha, sha);
  const entry = MCP_EVENT_REGISTRY.get("github.workflow_run")!;
  assert.equal(entry.matches(entry.parseFilters({ repo: "acme/api", headSha: sha }), event.data), true);
  assert.equal(entry.matches(entry.parseFilters({ repo: "acme/api", headSha: otherSha }), event.data), false);
  assert.equal((event.detail.pullRequests as McpEventRecord[])[0]!.headSha, otherSha);
  for (const data of [event.data, event.detail, event.detail.run as McpEventRecord]) {
    for (const key of ["checkedOutSha", "testedSha", "checkoutSha"]) assert.equal(Object.hasOwn(data, key), false);
  }
});

test("two delivery IDs for one attempt are two occurrences with one work recordRef", async () => {
  const one = await normalizeWorkflowRun({ ...fixture(), deliveryId: " one " });
  const two = await normalizeWorkflowRun({ ...fixture(), deliveryId: "two" });
  assert.ok(one && two);
  assert.equal(one.sourceId, "github:one");
  assert.equal(two.sourceId, "github:two");
  assert.deepEqual(one.recordRef, two.recordRef);
  assert.deepEqual(one.data, two.data);
  const repeated = await normalizeWorkflowRun({ ...fixture(), timestamp: "2027-01-01T00:00:00Z", deliveryId: "one" });
  assert.deepEqual(repeated, { ...one, detail: { ...one.detail, deliveryId: "one" } });
});

test("same branch in a different fork cannot match another headRepo", async () => {
  const one = await normalizeWorkflowRun(fixture());
  const two = await normalizeWorkflowRun(fixture({ head_repository: { id: 44, full_name: "Other/API" } }));
  assert.ok(one && two);
  const args = parse({ repo: "acme/api", branch: "feature/login", headRepo: "contributor/api" });
  assert.equal(matchesWorkflowRun(args, one.data), true);
  assert.equal(matchesWorkflowRun(args, two.data), false);
  assert.equal(matchesWorkflowRun(parse({ repo: "other/api" }), one.data), false);
});

test("conflicting valid SHA for the same attempt is preserved, never merged; malformed SHA has no occurrence", async () => {
  const one = await normalizeWorkflowRun(fixture());
  assert.ok(one);
  const before = structuredClone(one);
  const conflict = await normalizeWorkflowRun(fixture({ head_sha: otherSha }));
  assert.ok(conflict);
  assert.equal(conflict.recordRef?.id, one.recordRef?.id);
  assert.notEqual(conflict.sourceId, one.sourceId);
  assert.equal(conflict.data.headSha, otherSha);
  assert.deepEqual(one, before);
  const sameDelivery = await normalizeWorkflowRun({ ...fixture(), deliveryId: "one-delivery" });
  const sameDeliveryConflict = await normalizeWorkflowRun({ ...fixture({ head_sha: otherSha }), deliveryId: "one-delivery" });
  assert.ok(sameDelivery && sameDeliveryConflict);
  assert.equal(sameDelivery.sourceId, sameDeliveryConflict.sourceId);
  assert.equal(sameDelivery.data.headSha, sha);
  assert.equal(sameDeliveryConflict.data.headSha, otherSha);
  assert.equal(matchesWorkflowRun(parse({ repo: "acme/api", headSha: sha }), conflict.data), false);
  for (const head_sha of ["short", "g".repeat(40), "", null, undefined]) assert.equal(await normalizeWorkflowRun(fixture({ head_sha })), null);
});

test("headerless retry is stable across arrival, key ordering and canonical event aliases; rerun is distinct", async () => {
  const original = fixture(), one = await normalizeWorkflowRun(original);
  const alias = await normalizeWorkflowRun({ ...original, eventType: "workflow_run", timestamp: "2027-01-01T00:00:00Z", payload: Object.fromEntries(Object.entries(original.payload).reverse()) });
  const rerun = await normalizeWorkflowRun(fixture({ run_attempt: 2 }));
  assert.ok(one && alias && rerun);
  assert.equal(one.sourceId, alias.sourceId);
  assert.notEqual(one.sourceId, rerun.sourceId);
});

test("missing and new conclusions become unknown, never a successful result", async () => {
  for (const conclusion of [undefined, null, "a_future_outcome", "SUCCESS", 1]) {
    const event = await normalizeWorkflowRun(fixture({ conclusion }));
    assert.ok(event);
    assert.equal(event.data.conclusion, "unknown");
    assert.equal(matchesWorkflowRun(parse({ repo: "acme/api", conclusions: ["success"] }), event.data), false);
    assert.equal(matchesWorkflowRun(parse({ repo: "acme/api", conclusions: ["unknown"] }), event.data), true);
  }
});

test("completion updated_at is a proxy; strict calendar, offset, caller and unknown timing preserve provenance", async () => {
  const cases: [unknown, string | null | undefined, string | null, string][] = [
    ["2026-02-28T23:00:00-05:00", arrival, "2026-03-01T04:00:00.000Z", "workflow_run.updated_at"],
    ["2024-02-29T18:00:00Z", arrival, "2024-02-29T18:00:00.000Z", "workflow_run.updated_at"],
    ["2026-02-30T18:00:00Z", arrival, new Date(arrival).toISOString(), "input.timestamp"],
    ["invalid", "2026-02-30T18:00:00Z", null, "unknown"],
    [null, undefined, null, "unknown"],
  ];
  for (const [updated_at, timestamp, expected, source] of cases) {
    const event = await normalizeWorkflowRun({ ...fixture({ updated_at }), timestamp });
    assert.ok(event);
    assert.equal(event.occurredAt?.toISOString() ?? null, expected);
    assert.equal(event.detail.occurredAtSource, source);
    assert.equal(event.detail.sourceTimestamped, source === "workflow_run.updated_at");
  }
});

test("only complete zoned ISO timestamps are source times, independent of host timezone", async () => {
  for (const updated_at of ["1", "x 5", "Mon, 22 Dec 2026 18:00:00 GMT", "2026-12-22", "2026-12-22T18:00:00", "2026-12-22 18:00:00Z", "2026-12-22T18:00Z", "2026-12-22T24:01:00Z", "2026-12-22T18:00:00+24:00", " 2026-12-22T18:00:00Z ", "2026-12-22T18:00:00Z\n"]) {
    const event = await normalizeWorkflowRun(fixture({ updated_at }));
    assert.ok(event);
    assert.equal(event.occurredAt?.toISOString(), new Date(arrival).toISOString(), updated_at);
    assert.equal(event.detail.occurredAtSource, "input.timestamp");
    assert.equal(event.detail.sourceTimestamped, false);
    const unknown = await normalizeWorkflowRun({ ...fixture({ updated_at }), timestamp: updated_at });
    assert.equal(unknown?.occurredAt, null);
    assert.equal(unknown?.detail.occurredAtSource, "unknown");
  }
  for (const [updated_at, expected] of [["2026-12-22T18:00:00.123Z", "2026-12-22T18:00:00.123Z"], ["2026-12-22T18:00:00+02:30", "2026-12-22T15:30:00.000Z"], ["2026-12-22T18:00:00.123456-03:30", "2026-12-22T21:30:00.123Z"]]) {
    const event = await normalizeWorkflowRun(fixture({ updated_at }));
    assert.equal(event?.occurredAt?.toISOString(), expected);
    assert.equal(event?.detail.occurredAtSource, "workflow_run.updated_at");
  }
});

test("unsupported activity, conflicting action and missing or unsafe required metadata produce no occurrence", async () => {
  for (const eventType of ["workflow_run.requested", "workflow_job.completed", "check_run.completed", "status", "pull_request.opened", "push"]) assert.equal(await normalizeWorkflowRun({ ...fixture(), eventType }), null);
  for (const action of ["requested", null, undefined]) assert.equal(await normalizeWorkflowRun(fixture({}, { action })), null);
  for (const status of ["in_progress", null]) assert.equal(await normalizeWorkflowRun(fixture({ status })), null);
  for (const key of ["id", "workflow_id", "run_attempt", "head_sha"]) for (const value of [undefined, null, "", 0, Number.MAX_SAFE_INTEGER + 1]) assert.equal(await normalizeWorkflowRun(fixture({ [key]: value })), null);
  assert.equal(await normalizeWorkflowRun(fixture({}, { repository: { full_name: "acme/api" } })), null);
  assert.equal(await normalizeWorkflowRun(fixture({}, { repository: { id: 42, full_name: "bad" } })), null);
  assert.equal(await normalizeWorkflowRun(fixture({ head_branch: "x".repeat(256) })), null);
});

test("unknown head repository and branch stay absent, and missing associations prove nothing", async () => {
  const event = await normalizeWorkflowRun(fixture({ head_branch: null, head_repository: null }));
  assert.ok(event);
  assert.equal(event.data.headRepo, null);
  assert.equal(event.data.branch, null);
  assert.deepEqual(event.detail.pullRequests, []);
  assert.equal(matchesWorkflowRun(parse({ repo: "acme/api", branch: "main" }), event.data), false);
  assert.equal(matchesWorkflowRun(parse({ repo: "acme/api", headRepo: "acme/api" }), event.data), false);
  assert.equal(matchesWorkflowRun(parse({ repo: "acme/api" }), event.data), true);
});

test("no, one and multiple PR associations do not fan out or replace the run-reported head SHA", async () => {
  const foreign = { ...pr(9), url: "https://api.github.com/repos/other/api/pulls/9" };
  const malformed = { ...pr(10), url: "https://github.com@attacker.invalid/acme/api/pull/10" };
  const event = await normalizeWorkflowRun(fixture({ pull_requests: [pr(2), pr(1), pr(1), foreign, malformed] }));
  assert.ok(event);
  const prs = event.detail.pullRequests as McpEventRecord[];
  assert.deepEqual(prs.map(item => item.number), [1, 2]);
  assert.equal(prs[0]!.headSha, otherSha);
  assert.equal(event.data.headSha, sha);
  assert.equal(Object.hasOwn(event.data, "pullNumber"), false);
  assert.equal(event.detail.associationsSupplied, 5);
  assert.equal(event.detail.associationsRetained, 2);
  assert.equal((await normalizeWorkflowRun(fixture({ pull_requests: [pr(1)] })))?.detail.associationsRetained, 1);
});

test("native PR repo id/name/url shape retains both repository identities without full_name", async () => {
  const event = await normalizeWorkflowRun(fixture({ pull_requests: [pr(1)] }));
  assert.ok(event);
  const association = (event.detail.pullRequests as McpEventRecord[])[0]!;
  assert.equal(association.headRepo, "contributor/api");
  assert.equal(association.headRepositoryId, "43");
  assert.equal(association.baseRepo, "acme/api");
  assert.equal(association.baseRepositoryId, "42");
  assert.equal(association.headRepoUnavailableReason, undefined);
});

test("unusable head repository evidence stays null with a reason and retains a valid ID", async () => {
  const invalid = [
    { id: 43, name: "API" },
    { id: 43, name: "API", url: "https://attacker.invalid/repos/Contributor/API" },
    { id: 43, name: "API", url: "https://api.github.com@attacker.invalid/repos/Contributor/API" },
    { id: 43, name: "API", url: "https://api.github.com/repos/Contributor/API?token=EXCLUDED_SENTINEL" },
    { id: 43, name: "Other", url: "https://api.github.com/repos/Contributor/API" },
    { id: 43, full_name: "other/api", url: "https://api.github.com/repos/Contributor/API" },
  ];
  for (const repo of invalid) {
    const association = { ...pr(1), head: { ...pr(1).head, repo } };
    const event = await normalizeWorkflowRun(fixture({ pull_requests: [association] }));
    assert.ok(event);
    const selected = (event.detail.pullRequests as McpEventRecord[])[0]!;
    assert.equal(selected.headRepo, null);
    assert.equal(selected.headRepositoryId, "43");
    assert.equal(typeof selected.headRepoUnavailableReason, "string");
    assert.equal(JSON.stringify(event.detail).includes("EXCLUDED_SENTINEL"), false);
  }
});

test("generated rule matching and reference matching agree for canonical selector combinations", async () => {
  const event = await normalizeWorkflowRun(fixture());
  assert.ok(event);
  for (const branch of [undefined, "feature/login", "Feature/login", "other"]) for (const headRepo of [undefined, "contributor/api", "other/api"]) for (const conclusions of [undefined, ["failure"], ["success"], ["failure", "success"]]) for (const headSha of [undefined, sha, otherSha]) {
    const args = parse({ repo: "Acme/API", branch, headRepo, conclusions, headSha });
    assert.equal(matchesMcpEventFilters({ filters: WORKFLOW_FILTERS }, args, event.data), matchesWorkflowRun(args, event.data));
  }
  for (const args of [{ repo: "acme/api", workflowId: "17", runId: "12345", runAttempt: 1 }, { repo: "acme/api", runId: "12345", runAttempt: 2 }, { repo: "acme/api", branchPrefix: "feature/*" }]) {
    const parsed = parse(args);
    assert.equal(matchesMcpEventFilters({ filters: WORKFLOW_FILTERS }, parsed, event.data), matchesWorkflowRun(parsed, event.data));
  }
});

test("large metadata and PR lists obey every envelope bound, with independent markers and no excluded content", async () => {
  const secret = "EXCLUDED_SENTINEL";
  const input = fixture({
    pull_requests: Array.from({ length: 129 }, (_, i) => pr(i + 1, "文".repeat(255))),
    name: "😀".repeat(6000), inputs: { secret }, logs_url: secret, output: { text: secret },
    head_commit: { message: secret, author: { email: secret } },
  }, { workflow: { name: "😀".repeat(6000), path: "p".repeat(6000), secret }, token: secret, headers: { authorization: secret }, deployment: { payload: secret } });
  const event = await normalizeWorkflowRun(input);
  assert.ok(event);
  assert.equal(exceededMcpEventDetailLimit(event.detail), null);
  assert.equal(event.detail.truncated, true);
  assert.ok((event.detail.associationsRetained as number) < 128);
  assert.equal(event.detail.associationsSupplied, 129);
  assert.equal(event.data.headSha, sha);
  assert.ok(!JSON.stringify(event.detail).includes(secret));
  assert.ok(!JSON.stringify(event.data).includes(secret));
  const projected = MCP_EVENT_REGISTRY.get("github.workflow_run")!.projectFields(event.data, event);
  assert.equal(exceededMcpEventFieldLimit(projected.fields), null);
  assert.equal(projected.truncated, false, "detail-only cut never marks the root");
  assert.equal(Object.hasOwn(projected.fields, "truncated"), false);
  assert.deepEqual(projected.recordRef, event.recordRef);
  assert.ok(Object.keys(projected.fields).length <= EVENT_LIMITS.fieldKeys);
  assert.ok(new TextEncoder().encode(JSON.stringify(projected.fields)).length <= EVENT_LIMITS.fieldsBytes);
  assert.ok(new TextEncoder().encode(JSON.stringify(event.detail)).length <= EVENT_LIMITS.detailBytes);
  for (const value of Object.values(projected.fields)) if (typeof value === "string") assert.ok(new TextEncoder().encode(value).length <= EVENT_LIMITS.stringBytes);
  assert.ok(String(event.data.summary).length <= 200);
  assert.ok(event.recordRef!.url!.length <= EVENT_LIMITS.recordRefUrlChars);
  let level: unknown[] = [{ detail: event.detail, fields: projected.fields }];
  for (let depth = 0; level.length; depth++) {
    assert.ok(depth <= EVENT_LIMITS.jsonDepth);
    level = level.flatMap(value => value && typeof value === "object" ? Object.values(value) : []);
  }
});

test("association bounds retain 128 at the small-record boundary, then mark 129 as selected detail", async () => {
  const below = await normalizeWorkflowRun(fixture({ pull_requests: Array.from({ length: 128 }, (_, i) => pr(i + 1)) }));
  const above = await normalizeWorkflowRun(fixture({ pull_requests: Array.from({ length: 129 }, (_, i) => pr(i + 1)) }));
  assert.equal(below?.detail.associationsRetained, 128);
  assert.equal(below?.detail.truncated, undefined);
  assert.equal(above?.detail.associationsRetained, 128);
  assert.equal(above?.detail.truncated, true);
});

test("escaped raw dates cannot exhaust compact detail or defeat caller-time fallback", async () => {
  const rawDate = "\0".repeat(4096);
  for (const timestamp of [arrival, undefined]) {
    const event = await normalizeWorkflowRun({ ...fixture({ created_at: rawDate, updated_at: rawDate, run_started_at: rawDate }), timestamp });
    assert.ok(event);
    assert.equal(event.occurredAt?.toISOString() ?? null, timestamp ? new Date(timestamp).toISOString() : null);
    assert.equal(event.detail.occurredAtSource, timestamp ? "input.timestamp" : "unknown");
    assert.equal(event.detail.sourceTimestamped, false);
    assert.equal(event.detail.truncated, true);
    const run = event.detail.run as McpEventRecord;
    for (const key of ["createdAt", "updatedAt", "startedAt"]) {
      assert.equal(run[key], null);
      assert.equal(run[`${key}Valid`], false);
    }
    assert.equal(exceededMcpEventDetailLimit(event.detail), null);
    assert.equal(MCP_EVENT_REGISTRY.get("github.workflow_run")!.projectFields(event.data, event).truncated, false);
  }
  const ordinary = await normalizeWorkflowRun(fixture({ pull_requests: Array.from({ length: 129 }, (_, i) => pr(i + 1, "文".repeat(255))) }));
  assert.ok(ordinary);
  assert.equal(ordinary.detail.truncated, true);
  const run = ordinary.detail.run as McpEventRecord;
  assert.equal(run.updatedAt, completed);
  assert.equal(run.createdAt, "2026-12-20T10:00:00Z");
  assert.equal(run.startedAt, "2026-12-22T17:00:00Z");
  for (const key of ["createdAtValid", "updatedAtValid", "startedAtValid"]) assert.equal(run[key], true);
});

test("maximal matching values stay intact and a summary-only cut marks the root independently", async () => {
  const repo = `${"a".repeat(100)}/${"b".repeat(100)}`;
  const runId = "18446744073709551615", workflowId = "18446744073709551614";
  const branch = "文".repeat(255);
  const event = await normalizeWorkflowRun(fixture({ id: runId, workflow_id: workflowId, run_attempt: Number.MAX_SAFE_INTEGER, head_branch: branch, head_repository: { id: "43", full_name: repo } }, { repository: { id: "18446744073709551613", full_name: repo } }));
  assert.ok(event);
  assert.equal(event.data.runId, runId);
  assert.equal(event.data.workflowId, workflowId);
  assert.equal(event.data.branch, branch);
  assert.equal(event.detail.truncated, undefined);
  assert.equal(event.summaryTruncated, true);
  const entry = MCP_EVENT_REGISTRY.get("github.workflow_run")!;
  const projection = entry.projectFields(event.data, event);
  assert.equal(projection.truncated, true);
  assert.equal(projection.fields.branch, branch);
  assert.equal(exceededMcpEventFieldLimit(projection.fields), null);
  assert.equal(exceededMcpEventDetailLimit(event.detail), null);
  assert.ok(entry.matches(entry.parseFilters({ repo, runId, runAttempt: Number.MAX_SAFE_INTEGER, headSha: sha, headRepo: repo, branch }), projection.fields));
});

test("registry exposes the package-owned declaration and existing GitHub declarations never duplicate it", async () => {
  const entry = MCP_EVENT_REGISTRY.get("github.workflow_run");
  assert.ok(entry);
  assert.equal(entry.packageName, "@relayfile/mcp-events");
  assert.equal(entry.revision, 1);
  assert.deepEqual(entry.sourceWebhookTypes, ["workflow_run"]);
  for (const name of ["github.pull_request", "github.issue", "github.branch"]) assert.equal(await MCP_EVENT_REGISTRY.get(name)!.declaration.normalize(fixture()), null);
  assert.equal(entry.matches(entry.parseFilters({ repo: "acme/api", conclusions: ["failure"] }), (await entry.declaration.normalize(fixture()))!.data), true);
});
