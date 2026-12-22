import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import { mcpEvents, linearCommentMcpEvent, linearIssueMcpEvent } from "./mcp-events.js";
import { exceededMcpEventDetailLimit, exceededMcpEventFieldLimit, projectMcpEventFields } from "@relayfile/adapter-core/mcp-events";
import type { McpEventInput } from "@relayfile/adapter-core/mcp-events";
const fixtures = [
  {
    eventType: "issue.update",
    payload: {
      type: "Issue",
      action: "update",
      data: {
        id: "issue-1",
        identifier: "ENG-1",
        title: "Ship it",
        projectId: "project-1",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    },
  },
  {
    eventType: "comment.create",
    payload: {
      type: "Comment",
      action: "create",
      data: {
        id: "comment-1",
        issueId: "issue-1",
        body: "Review me",
        issue: { id: "issue-1", identifier: "ENG-1", projectId: "project-1" },
        createdAt: "2026-12-01T00:00:00Z",
      },
    },
  },
];
const expected = [
  {
    id: "issue-1",
    issueId: "issue-1",
    identifier: "ENG-1",
    projectId: "project-1",
    connectionId: "c",
    action: "update",
    title: "Ship it",
    url: null,
    summary: "ENG-1 issue updated: Ship it",
    agent: "inbox",
  },
  {
    id: "comment-1",
    issueId: "issue-1",
    identifier: "ENG-1",
    projectId: "project-1",
    connectionId: "c",
    action: "create",
    title: null,
    url: null,
    summary: "ENG-1 comment created: Review me",
    agent: "inbox",
  },
];
for (const [index, event] of mcpEvents.entries()) {
  test(`${event.definition.name} golden schemas, matching, summaries and detail`, async () => {
    const ajv = new Ajv({ strict: false });
    const args = event.parseArguments({ issue: "ENG-1", project: "project-1" });
    assert.ok(ajv.compile(event.definition.inputSchema)(args));
    const occurrence = await event.normalize({
      workspaceId: "w",
      connectionId: "c",
      ...fixtures[index],
    } as McpEventInput);
    assert.ok(occurrence);
    assert.deepEqual(event.payload(occurrence, "inbox"), expected[index]);
    assert.ok(
      ajv.compile(event.definition.payloadSchema)(
        event.payload(occurrence, "inbox"),
      ),
    );
    assert.ok(event.matches(args, occurrence.data));
    assert.equal(event.matches({ issue: "other" }, occurrence.data), false);
    assert.equal(
      event.matches({ ...args, connectionId: "other" }, occurrence.data),
      false,
    );
    assert.ok(event.summarize(occurrence).length <= 200);
    assert.ok(event.detail(occurrence));
    assert.equal(
      occurrence.occurredAt?.toISOString(),
      "2026-12-01T00:00:00.000Z",
    );
    if (index === 0)
      assert.equal(event.summarize(occurrence), "ENG-1 issue updated: Ship it");
  });
  test(`${event.definition.name} retry dedupe, connection scope and unrelated events`, async () => {
    const input = {
      workspaceId: "w",
      connectionId: "c",
      ...fixtures[index],
    } as McpEventInput;
    const first = await event.normalize(input);
    assert.ok(first);
    assert.equal((await event.normalize(input))?.sourceId, first.sourceId);
    const otherPayload = {
      ...input.payload,
      data: {
        ...(input.payload.data as Record<string, unknown>),
        id: "other-record",
      },
    };
    const batchFirst = await event.normalize({ ...input, deliveryId: "batch" });
    const batchOther = await event.normalize({
      ...input,
      deliveryId: "batch",
      payload: otherPayload,
    });
    assert.ok(batchFirst);
    assert.ok(batchOther);
    assert.notEqual(batchFirst.sourceId, batchOther.sourceId);
    assert.notEqual(
      (await event.normalize({ ...input, connectionId: "other" }))?.sourceId,
      first.sourceId,
    );
    assert.notEqual(
      (await event.normalize({ ...input, deliveryId: "a" }))?.sourceId,
      (await event.normalize({ ...input, deliveryId: "b" }))?.sourceId,
    );
    assert.equal(
      await event.normalize({ ...input, eventType: "unrelated.created" }),
      null,
    );
    assert.equal(await event.normalize({ ...input, payload: {} }), null);
    assert.throws(() => event.parseArguments({}));
    assert.throws(() => event.parseArguments({ unknown: true }));
  });
}

test("Linear terminal issue state is explicit in summaries and preserves update filtering", async () => {
  const event = mcpEvents[0];
  assert.ok(event);
  const input = {
    workspaceId: "w",
    eventType: "issue.update",
    payload: {
      type: "Issue",
      action: "update",
      data: {
        id: "issue-1",
        identifier: "ENG-1",
        title: "Ship it",
        state: { type: "completed" },
      },
    },
  };
  const occurrence = await event.normalize(input);
  assert.ok(occurrence);
  assert.equal(occurrence.data.action, "update");
  assert.equal(event.summarize(occurrence), "ENG-1 issue completed: Ship it");
});


test("Linear normalized callback preserves changes/time and resolves projectless comment references", async () => {
  const { normalizeLinearWebhook } = await import("./webhook-normalizer.js");
  const native = normalizeLinearWebhook({
    action: "update", type: "Comments", createdAt: "2026-03-28T11:00:00.000Z",
    metadata: { provider: "linear", connectionId: "conn_linear_456" },
    data: { id: "comment_123", body: "Looks good.", issue: { id: "issue_456", identifier: "ENG-456" } },
    previousData: { body: "Earlier" },
  });
  const input = { ...native, workspaceId: "w" };
  const before = await linearCommentMcpEvent.normalize(input);
  assert.ok(before);
  assert.equal(before.occurredAt?.toISOString(), "2026-03-28T11:00:00.000Z");
  assert.deepEqual(before.detail.changes, { body: "Earlier" });
  const after = await linearCommentMcpEvent.normalizeWithIssue(input, async query => {
    assert.deepEqual(query, { workspaceId: "w", connectionId: "conn_linear_456", issueId: "issue_456" });
    return { id: "issue_456", project: { id: "p" } };
  });
  assert.ok(after);
  assert.equal(after.sourceId, before.sourceId);
  assert.ok(linearCommentMcpEvent.matches({ project: "p" }, after.data));
  assert.equal(linearCommentMcpEvent.matches({ project: "other" }, after.data), false);
  await assert.rejects(linearCommentMcpEvent.normalizeWithIssue(input, async () => null), /unavailable/);
  await assert.rejects(linearCommentMcpEvent.normalizeWithIssue(input, async () => ({ id: "other", projectId: "p" })), /unavailable/);
  const unassigned = await linearCommentMcpEvent.normalizeWithIssue(input, async () => ({ id: "issue_456", projectId: null }));
  assert.equal(unassigned?.data.projectId, null);
  const issue = await linearIssueMcpEvent.normalize({ workspaceId: "w", eventType: "issue.update", payload: {
    data: { id: "i" }, _webhook: { previousData: { title: "Old" }, createdAt: "2026-03-28T12:00:00Z" }
  } });
  assert.deepEqual(issue?.detail.changes, { title: "Old" });
  assert.equal(issue?.occurredAt?.toISOString(), "2026-03-28T12:00:00.000Z");
  const later = await linearIssueMcpEvent.normalize({ workspaceId: "w", eventType: "issue.update", payload: {
    data: { id: "i" }, _webhook: { previousData: { title: "Old" }, createdAt: "2026-03-28T13:00:00Z" }
  } });
  assert.notEqual(issue?.sourceId, later?.sourceId);
});


test("linear action filters reject non-string values", () => {
  for (const event of mcpEvents) {
    for (const invalid of [["update"], { toString: () => "update" }, null, 1, true]) {
      assert.throws(() => event.parseArguments({ ...{ issue: "ENG-1" }, actions: [invalid] }), /actions/);
    }
  }
});


test("Linear removal uses occurrence time rather than the last entity edit", async () => {
  for (const [kind, event] of [["issue", mcpEvents[0]], ["comment", mcpEvents[1]]] as const) {
    const occurrence = await event.normalize({ workspaceId: "w", eventType: `${kind}.remove`, payload: {
      data: { id: "record-1", updatedAt: "2026-12-01T00:00:00Z", createdAt: "2026-11-01T00:00:00Z", issueId: "issue-1" },
      createdAt: "2026-12-02T00:00:00Z",
    } });
    assert.equal(occurrence?.occurredAt?.toISOString(), "2026-12-02T00:00:00.000Z");
    const normalized = await event.normalize({ workspaceId: "w", eventType: `${kind}.remove`, payload: {
      data: { id: "record-1", updatedAt: "2026-12-01T00:00:00Z", issueId: "issue-1" },
      _webhook: { createdAt: "2026-12-03T00:00:00Z" },
    } });
    assert.equal(normalized?.occurredAt?.toISOString(), "2026-12-03T00:00:00.000Z");
  }
});

test("Linear explicit null parent project context is unassigned without a lookup", async () => {
  let lookups = 0;
  for (const key of ["projectId", "project"]) {
    const occurrence = await linearCommentMcpEvent.normalizeWithIssue({
      workspaceId: "w", eventType: "comment.update", payload: {
        data: { id: "c", issue: { id: "i", [key]: null } },
      },
    }, async () => { lookups++; return null; });
    assert.ok(occurrence);
    assert.equal(occurrence.data.projectId, null);
    assert.equal(linearCommentMcpEvent.matches({ project: "p" }, occurrence.data), false);
    assert.ok(linearCommentMcpEvent.matches({ issue: "i" }, occurrence.data));
  }
  assert.equal(lookups, 0);
});


test("Linear native input occurrence times distinguish otherwise identical facts", async () => {
  const input = { workspaceId: "w", eventType: "issue.update", payload: { data: { id: "i" } } };
  const first = await linearIssueMcpEvent.normalize({ ...input, timestamp: "2026-12-01T00:00:00Z" });
  const second = await linearIssueMcpEvent.normalize({ ...input, timestamp: "2026-12-01T00:00:01Z" });
  assert.ok(first && second);
  assert.notEqual(first.sourceId, second.sourceId);
});


test("large linear detail fits the envelope without altering match fields or identity", async () => {
  const body = '\"\\\n😀'.repeat(30000);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "large-event", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload.data as Record<string, unknown>;
    entity[index === 0 ? "description" : "body"] = body;
    input.payload.previousData = { old: body };
    const occurrence = await event.normalize(input);
    assert.ok(occurrence);
    assert.equal(exceededMcpEventDetailLimit(event.detail(occurrence)), null);
    assert.equal(occurrence.detail.truncated, true);
    assert.ok(body.trim().startsWith(String(occurrence.detail.text)));
    assert.ok(Array.from(String(occurrence.detail.text)).length < Array.from(body.trim()).length);
    assert.doesNotMatch(String(occurrence.detail.text), /[\uD800-\uDFFF]/u);
    assert.equal(exceededMcpEventFieldLimit(occurrence.match), null);
    assert.equal(occurrence.data.summary, event.payload(occurrence, "inbox").summary);
    assert.equal((await event.normalize(input))?.sourceId, occurrence.sourceId);
    // Read snapshots may shorten display copies; filtering always uses the original fields.
    assert.equal(occurrence.match, occurrence.data);
    assert.equal(occurrence.data.title, index === 0 ? "Ship it" : null);
  }
});


test("oversized linear matching fields remain intact for the host to refuse", async () => {
  const selector = "x".repeat(1025);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload.data as Record<string, unknown>;
    if (index === 0) { entity.id = selector; entity.description = "😀".repeat(30000); }
    else {
      entity.issueId = selector;
      (entity.issue as Record<string, unknown>).id = selector;
      entity.body = "😀".repeat(30000);
    }
    const occurrence = await event.normalize(input);
    assert.ok(occurrence);
    assert.equal(occurrence.data.issueId, selector);
    assert.equal(occurrence.match.issueId, selector);
    assert.equal(exceededMcpEventFieldLimit(occurrence.match), "fields: 1024 bytes per string");
    assert.throws(() => projectMcpEventFields(event, occurrence.data), /1024 bytes per string/);
    assert.equal(exceededMcpEventDetailLimit(occurrence.detail), null);
    assert.equal(occurrence.detail.truncated, true);
    assert.equal(occurrence.detail.issueId, selector);
  }
});


test("linear details preserve all metadata at 65536 bytes and above", async () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const prefix = "stable-content-".repeat(30);
  const url = `https://example.test/${"u".repeat(900)}`;
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "boundary-fact", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload.data as Record<string, unknown>;
    const setBody = (body: string) => { entity[index === 0 ? "description" : "body"] = body; };
    entity.url = url;
    entity.padding = "";
    setBody(prefix);
    let baseline = await event.normalize(input);
    assert.ok(baseline);
    assert.notEqual(baseline.detail.truncated, true);
    if ((65536 - bytes(baseline.detail)) % 2) {
      entity.padding = "p";
      baseline = await event.normalize(input);
      assert.ok(baseline);
    }
    // Body occurs once in raw entity and once in rendered text; the first 200
    // characters keep the wake summary constant as the tail grows.
    const remaining = 65536 - bytes(baseline.detail);
    assert.ok(remaining > 0 && remaining % 2 === 0);
    const exact = prefix + "x".repeat(remaining / 2);
    for (const body of [exact, `${exact}😀`]) {
      setBody(body);
      const occurrence = await event.normalize(input);
      assert.ok(occurrence);
      const detail = event.detail(occurrence);
      assert.ok(bytes(detail) <= 65536);
      assert.equal(detail.truncated === true, body !== exact);
      if (body === exact) assert.equal(bytes(detail), 65536);
      for (const [key, value] of Object.entries(occurrence.data)) assert.deepEqual(detail[key], value, key);
      assert.equal(detail.url, url);
      assert.ok(body.startsWith(String(detail.text)));
      assert.doesNotMatch(String(detail.text), /[\uD800-\uDFFF]/u);
      if (body !== exact) assert.equal(detail.entity, undefined);
      else assert.deepEqual(detail.entity, entity);
    }
  }
});
