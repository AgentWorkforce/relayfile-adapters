import assert from "node:assert/strict";
import test from "node:test";
import { MCP_EVENT_REGISTRY, EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS, exceededMcpEventDetailLimit, exceededMcpEventFieldLimit, type McpEventInput } from "./index.js";

const pageId = "0123456789abcdef0123456789abcdef";
const body = '文😀"\\\n'.repeat(30000);
const input = (eventType: string, payload: Record<string, unknown>): McpEventInput => ({
  workspaceId: "workspace", connectionId: "connection", deliveryId: "delivery", eventType, payload,
});
const fixtures: [string, Record<string, unknown>, (body: string) => McpEventInput][] = [
  ["github.pull_request", { repo: "acme/api" }, body => input("pull_request.opened", { repository: { full_name: "acme/api" }, action: "opened", pull_request: { number: 1, body, html_url: "https://github.com/acme/api/pull/1" } })],
  ["github.issue", { repo: "acme/api" }, body => input("issues.opened", { repository: { full_name: "acme/api" }, action: "opened", issue: { number: 1, body, labels: [], html_url: "https://github.com/acme/api/issues/1" } })],
  ["github.branch", { repo: "acme/api" }, message => input("push", { repository: { full_name: "acme/api" }, ref: "refs/heads/topic", created: true, after: "abc", head_commit: { id: "abc", message, url: "https://github.com/acme/api/commit/abc" } })],
  ["github.workflow_run", { repo: "acme/api" }, name => input("workflow_run.completed", { repository: { id: 1, full_name: "acme/api" }, action: "completed", workflow: { name }, workflow_run: { id: 2, workflow_id: 3, run_attempt: 1, head_sha: "a".repeat(40), head_branch: "main", status: "completed", conclusion: "failure" } })],
  ["slack.message.created", { channel: "C12345678" }, text => input("message.created", { channel: "C12345678", ts: "1700000000.000001", text })],
  ["notion.page.updated", { page: pageId }, content => input("page.content_updated", { id: pageId, title: "Plan", content, url: "https://notion.so/page", last_edited_time: "2026-12-01T00:00:00Z" })],
  ["linear.issue", { issue: "i" }, description => input("issue.update", { type: "Issue", action: "update", data: { id: "i", projectId: "p", description } })],
  ["linear.comment", { issue: "i" }, body => input("comment.create", { type: "Comment", action: "create", data: { id: "c", issueId: "i", issue: { id: "i", projectId: "p" }, body } })],
  ["jira.issue", { issue: "i" }, description => input("issue.updated", { issue: { id: "i", fields: { project: { id: "p" }, description } } })],
  ["jira.comment", { issue: "i" }, body => input("comment.created", { comment: { id: "c", body }, issue: { id: "i", fields: { project: { id: "p" } } } })],
  ["gitlab.merge_request", { project: "acme/api" }, description => input("merge_request.open", { object_kind: "merge_request", project: { path_with_namespace: "acme/api" }, object_attributes: { iid: 1, description, url: "https://gitlab.com/acme/api/-/merge_requests/1" } })],
];
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
function assertWireDepth(value: unknown) {
  let level: unknown[] = [JSON.parse(JSON.stringify(value))];
  for (let depth = 0; level.length; depth += 1) {
    assert.ok(depth <= EVENT_LIMITS.jsonDepth, `wire depth ${depth}`);
    level = level.flatMap(value => value && typeof value === "object" ? Object.values(value) : []);
  }
}
async function envelope(name: string, args: Record<string, unknown>, source: McpEventInput) {
  const entry = MCP_EVENT_REGISTRY.get(name)!;
  const event = await entry.declaration.normalize(source);
  assert.ok(event, name);
  const recordRef = event.recordRef ?? { id: event.sourceId, ...(typeof event.data.url === "string" ? { url: event.data.url } : {}) };
  const projected = entry.projectFields(event.data, { ...event, recordRef });
  const summary = entry.declaration.summarize(event);
  const wire = { version: 2, catalogVersion: MCP_EVENT_REGISTRY.catalogVersion, name, provider: entry.providerId,
    workspaceId: source.workspaceId, providerAccountId: source.connectionId, sourceId: event.sourceId,
    occurredAt: event.occurredAt?.toISOString() ?? null, fields: projected.fields, summary,
    detail: event.detail, recordRef: projected.recordRef, ...(projected.truncated ? { truncated: true } : {}) };
  assert.equal(exceededMcpEventFieldLimit(wire.fields), null);
  assert.equal(exceededMcpEventDetailLimit(wire.detail), null);
  assert.ok(Object.keys(wire.fields).length <= EVENT_LIMITS.fieldKeys);
  assert.ok(bytes(wire.fields) <= EVENT_LIMITS.fieldsBytes);
  assert.ok(bytes(wire.detail) <= EVENT_LIMITS.detailBytes);
  for (const value of Object.values(wire.fields)) {
    if (typeof value === "string") assert.ok(new TextEncoder().encode(value).length <= EVENT_LIMITS.stringBytes);
    if (Array.isArray(value)) {
      assert.ok(value.length <= EVENT_LIMITS.listItems);
      for (const item of value) assert.ok(new TextEncoder().encode(item).length <= EVENT_LIMITS.listItemBytes);
    }
  }
  assert.ok(summary.trim().length > 0);
  assert.ok(Array.from(summary).length <= MCP_EVENT_SUMMARY_MAX_CHARS);
  assert.ok(!wire.recordRef?.url || wire.recordRef.url.length <= EVENT_LIMITS.recordRefUrlChars);
  assert.equal(Object.hasOwn(wire.fields, "truncated"), false);
  assert.ok(!Object.hasOwn(wire, "truncated") || wire.truncated === true);
  assertWireDepth(wire);
  assert.ok(entry.matches(entry.parseFilters(args), wire.fields));
  return { event, wire };
}
for (const [name, args, make] of fixtures) {
  test(`${name}: oversized and degenerate v2 envelopes obey all exported bounds`, async () => {
    const oversized = await envelope(name, args, make(body));
    const detailRecord = oversized.event.detail.record as Record<string, unknown> | undefined;
    assert.equal(oversized.event.detail.truncated === true || detailRecord?.truncated === true, true);
    // Isolate detail loss from any independently shortened message summary.
    const entry = MCP_EVENT_REGISTRY.get(name)!;
    const projected = entry.projectFields({ ...oversized.event.data, summary: "Short" }, { ...oversized.event, summaryTruncated: false });
    assert.equal(projected.truncated, false);
    assert.equal(Object.hasOwn({ ...(projected.truncated ? { truncated: true } : {}) }, "truncated"), false);
    const empty = await envelope(name, args, make(name === "slack.message.created" ? " \t\n " : ""));
    if (name === "slack.message.created") assert.equal(empty.wire.summary, "New Slack message");
  });
}

test("deep Jira ADF becomes a flat, marked read without changing match fields", async () => {
  let nested: Record<string, unknown> = { type: "text", text: "Deep note" };
  for (let i = 0; i < 16; i += 1) nested = { type: "bulletList", content: [{ type: "listItem", content: [nested] }] };
  const doc = { type: "doc", version: 1, content: [nested] };
  for (const name of ["jira.issue", "jira.comment"]) {
    const source = name === "jira.issue"
      ? input("issue.updated", { issue: { id: "i", fields: { project: { id: "p" }, description: doc } } })
      : input("comment.created", { comment: { id: "c", body: doc }, issue: { id: "i", fields: { project: { id: "p" } } } });
    const { event, wire } = await envelope(name, { issue: "i" }, source);
    assert.equal(event.detail.text, "Deep note");
    assert.equal(event.detail.truncated, true);
    assert.equal(Object.hasOwn(wire, "truncated"), false);
    assert.equal(Object.hasOwn(event.detail, "entity"), false);
    assert.equal(event.data.issueId, "i");
  }
});

test("every registered event has an oversized/degenerate envelope fixture", () => {
  assert.deepEqual(fixtures.map(([name]) => name).sort(), MCP_EVENT_REGISTRY.list().map(entry => entry.name).sort());
});

for (const name of ["github.pull_request", "slack.message.created"]) {
  test(`${name}: multibyte detail at 65536 bytes and just above stays valid`, async () => {
    const [, args, make] = fixtures.find(([eventName]) => eventName === name)!;
    const entry = MCP_EVENT_REGISTRY.get(name)!;
    let actor: string | undefined;
    const source = (body: string) => {
      const value = make(body);
      if (actor) value.payload.sender = { login: actor };
      return value;
    };
    let baseline = await entry.declaration.normalize(source("x"));
    assert.ok(baseline);
    const copies = name === "github.pull_request" ? 2 : 1;
    if ((EVENT_LIMITS.detailBytes - bytes(baseline.detail)) % copies) {
      actor = "k";
      baseline = await entry.declaration.normalize(source("x"));
      assert.ok(baseline);
    }
    const desiredBytes = 1 + (EVENT_LIMITS.detailBytes - bytes(baseline.detail)) / copies;
    assert.ok(Number.isInteger(desiredBytes));
    const exact = "文".repeat(Math.floor(desiredBytes / 3)) + "x".repeat(desiredBytes % 3);
    const full = await entry.declaration.normalize(source(exact));
    assert.ok(full);
    assert.equal(bytes(full.detail), EVENT_LIMITS.detailBytes);
    assert.notEqual(full.detail.truncated, true);
    assert.equal(full.detail.text, exact);
    const above = await envelope(name, args, source(exact + "文"));
    assert.equal(above.event.detail.truncated === true, name === "slack.message.created");
    assert.equal(Object.hasOwn(above.wire, "truncated"), name === "slack.message.created");
    assert.ok((exact + "文").startsWith(String(above.event.detail.text)));
    assert.equal(new TextDecoder().decode(new TextEncoder().encode(String(above.event.detail.text))), above.event.detail.text);
    if (name === "github.pull_request") {
      assert.equal((above.event.detail.pullRequest as Record<string, unknown>).number, 1);
      assert.equal((above.event.detail.pullRequest as Record<string, unknown>).url, "https://github.com/acme/api/pull/1");
    }
  });
}

test("GitHub review and comment selected reads keep IDs/links with one bounded body", async () => {
  for (const kind of ["pull_request_review", "pull_request_review_comment", "issue_comment"]) {
    const payload: Record<string, unknown> = {
      repository: { full_name: "acme/api" }, action: kind === "pull_request_review" ? "submitted" : "created",
      pull_request: { number: 1, body, html_url: "https://github.com/acme/api/pull/1" },
      review: { id: 7, state: "approved", body, html_url: "https://github.com/acme/api/review/7" },
      comment: { id: 9, body, html_url: "https://github.com/acme/api/comment/9" },
    };
    if (kind === "issue_comment") payload.issue = { number: 1, body, pull_request: {}, html_url: "https://github.com/acme/api/pull/1" };
    const { event } = await envelope("github.pull_request", { repo: "acme/api" }, input(`${kind}.${payload.action}`, payload));
    const subject = (kind === "pull_request_review" ? event.detail.review : event.detail.comment) as Record<string, unknown>;
    assert.equal(subject.id, kind === "pull_request_review" ? 7 : 9);
    assert.equal(Object.hasOwn(subject, "body"), false);
    assert.equal(event.detail.truncated, true);
    assert.ok(String(event.detail.text).length < body.length);
  }
});

test("GitHub approvals retain bounded parent context without turning it into review text", async () => {
  const parentBody = "文".repeat(22500);
  for (const reviewBody of [null, "", "Looks good"]) {
    const { event, wire } = await envelope("github.pull_request", { repo: "acme/api" }, input("pull_request_review.submitted", {
      repository: { full_name: "acme/api" }, action: "submitted",
      pull_request: { number: 1, body: parentBody, html_url: "https://github.com/acme/api/pull/1" },
      review: { id: 7, state: "approved", body: reviewBody, html_url: "https://github.com/acme/api/review/7" },
    }));
    assert.equal(event.detail.text, reviewBody);
    const parent = event.detail.pullRequest as Record<string, unknown>;
    const retained = String(parent.body);
    assert.ok(retained.length > 0 && retained.length < parentBody.length);
    assert.ok(parentBody.startsWith(retained));
    assert.equal(parent.number, 1);
    assert.equal(parent.url, "https://github.com/acme/api/pull/1");
    assert.equal((event.detail.review as Record<string, unknown>).id, 7);
    assert.equal(event.detail.truncated, true);
    assert.equal(Object.hasOwn(wire, "truncated"), false);
  }
});


test("GitHub deduplicates full bodies before claiming content was truncated", async () => {
  for (const name of ["github.pull_request", "github.issue", "github.branch"]) {
    const [, args, make] = fixtures.find(([eventName]) => eventName === name)!;
    for (const text of ["x".repeat(33000), "x".repeat(64000), "文".repeat(12000)]) {
      const { event } = await envelope(name, args, make(text));
      assert.equal(event.detail.text, text);
      assert.equal(Object.hasOwn(event.detail, "truncated"), false);
    }
  }
});

test("GitHub comments retain distinct parent context on every supported route", async () => {
  for (const [name, kind, parentKey] of [
    ["github.pull_request", "pull_request_review", "pullRequest"],
    ["github.pull_request", "pull_request_review_comment", "pullRequest"],
    ["github.pull_request", "issue_comment", "pullRequest"],
    ["github.issue", "issue_comment", "issue"],
  ]) {
    for (const [parentBody, primary, shortened, parentOmitted] of [
      ["文".repeat(22500), "OK", true, false],
      ["p".repeat(30000), "c".repeat(20000), false, false],
      ["Parent description", "c".repeat(100000), true, true],
    ] as const) {
      const action = kind === "pull_request_review" ? "submitted" : "created";
      const parent = { number: 1, body: parentBody, html_url: "https://github.com/acme/api/issues/1",
        ...(name === "github.pull_request" && kind === "issue_comment" ? { pull_request: {} } : {}) };
      const payload = { repository: { full_name: "acme/api" }, action,
        ...(kind.startsWith("pull_request") ? { pull_request: parent } : { issue: parent }),
        [kind === "pull_request_review" ? "review" : "comment"]: {
          id: 7, state: "approved", body: primary, html_url: "https://github.com/acme/api/comment/7",
        },
      };
      const { event } = await envelope(name, { repo: "acme/api" }, input(`${kind}.${action}`, payload));
      const retained = event.detail[parentKey] as Record<string, unknown>;
      if (parentOmitted) {
        assert.ok(String(event.detail.text).length > 0 && String(event.detail.text).length < primary.length);
        assert.ok(primary.startsWith(String(event.detail.text)));
        assert.equal(Object.hasOwn(retained, "body"), false);
      } else {
        assert.equal(event.detail.text, primary);
        assert.equal(typeof retained.body, "string");
        assert.ok(parentBody.startsWith(String(retained.body)));
        if (shortened) assert.ok(String(retained.body).length > 0 && String(retained.body).length < parentBody.length);
        else assert.equal(retained.body, parentBody);
      }
      assert.equal(event.detail.truncated === true, shortened);
      assert.equal(retained.number, 1);
      assert.equal(retained.url, parent.html_url);
      const subject = event.detail[kind === "pull_request_review" ? "review" : "comment"] as Record<string, unknown>;
      assert.equal(subject.id, 7);
      assert.equal(subject.url, "https://github.com/acme/api/comment/7");
    }
  }
});
