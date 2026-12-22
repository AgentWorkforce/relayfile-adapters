import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import { mcpEvents } from "./mcp-events.js";
import { exceededMcpEventDetailLimit, exceededMcpEventFieldLimit, projectMcpEventFields } from "@relayfile/adapter-core/mcp-events";
import type { McpEventInput } from "@relayfile/adapter-core/mcp-events";
const fixtures = [
  {
    eventType: "issue.updated",
    payload: {
      issue: {
        id: "issue-1",
        key: "ENG-1",
        fields: {
          summary: "Ship it",
          project: { id: "project-1", key: "ENG" },
          updated: "2026-12-01T00:00:00Z",
        },
      },
    },
  },
  {
    eventType: "comment.created",
    payload: {
      issue: {
        id: "issue-1",
        key: "ENG-1",
        fields: { project: { id: "project-1", key: "ENG" } },
      },
      comment: {
        id: "comment-1",
        body: "Review me",
        updated: "2026-12-01T00:00:00Z",
      },
    },
  },
];
const expected = [
  {
    id: "issue-1",
    issueId: "issue-1",
    issueKey: "ENG-1",
    projectId: "project-1",
    projectKey: "ENG",
    connectionId: "c",
    action: "updated",
    title: "Ship it",
    url: null,
    summary: "ENG-1 issue updated: Ship it",
    agent: "inbox",
  },
  {
    id: "comment-1",
    issueId: "issue-1",
    issueKey: "ENG-1",
    projectId: "project-1",
    projectKey: "ENG",
    connectionId: "c",
    action: "created",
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
    const field = index === 0 ? "issue" : "comment";
    const otherPayload = {
      ...input.payload,
      [field]: {
        ...(input.payload[field] as Record<string, unknown>),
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


test("jira action filters reject non-string values", () => {
  for (const event of mcpEvents) {
    for (const invalid of [["updated"], { toString: () => "updated" }, null, 1, true]) {
      assert.throws(() => event.parseArguments({ ...{ issue: "ENG-1" }, actions: [invalid] }), /actions/);
    }
  }
});


test("Jira normalized records preserve changelog and render ADF comments", async () => {
  const event = mcpEvents[1]!;
  const body = { type: "doc", version: 1, content: [
    { type: "paragraph", content: [{ type: "text", text: "Ship " }, { type: "text", text: "today" }] },
    { type: "paragraph", content: [{ type: "text", text: "Please review." }] },
  ] };
  const issue = { id: "i", key: "ENG-1", fields: { status: { name: "Done" } } };
  const occurrence = await event.normalize({ workspaceId: "w", eventType: "comment.completed", payload: {
    id: "c", body, issue,
    _webhook: { webhookEvent: "comment_created", changelog: { items: [{ field: "body" }] }, timestamp: "2026-12-01T00:00:00Z" },
  } });
  assert.ok(occurrence);
  assert.equal(occurrence.data.action, "created");
  assert.equal(occurrence.data.summary, "ENG-1 comment created: Ship today Please review.");
  assert.equal(occurrence.detail.text, "Ship today\nPlease review.");
  assert.deepEqual(occurrence.detail.entity, { id: "c", body });
  assert.deepEqual(occurrence.detail.changes, { items: [{ field: "body" }] });
  assert.equal(occurrence.occurredAt?.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(await event.normalize({ workspaceId: "w", eventType: "comment.completed", payload: { id: "c", issue } }), null);
  const updatedIssue = await mcpEvents[0]!.normalize({ workspaceId: "w", eventType: "issue.updated", payload: {
    id: "i", _webhook: { changelog: { items: ["change"] } }
  } });
  assert.deepEqual(updatedIssue?.detail.changes, { items: ["change"] });
});


test("Jira comments use their own occurrence time and never their parent edit time", async () => {
  const event = mcpEvents[1]!;
  for (const action of ["created", "updated", "deleted"]) {
    const occurrence = await event.normalize({ workspaceId: "w", eventType: `comment.${action}`, payload: {
      comment: { id: "c", created: "2026-12-01T00:00:00Z" },
      issue: { id: "i", fields: { updated: "2026-12-03T00:00:00Z" } },
      timestamp: "2026-12-02T00:00:00Z",
    } });
    assert.equal(occurrence?.occurredAt?.toISOString(), "2026-12-02T00:00:00.000Z");
  }
  const created = await event.normalize({ workspaceId: "w", eventType: "comment.created", payload: {
    comment: { id: "c", created: "2026-12-02T00:00:00Z" },
    issue: { id: "i", fields: { updated: "2026-12-01T00:00:00Z" } },
  } });
  assert.equal(created?.occurredAt?.toISOString(), "2026-12-02T00:00:00.000Z");
});


test("Jira retry identity ignores transport metadata but distinguishes native facts", async () => {
  const event = mcpEvents[1]!;
  const make = (timestamp: string, iat: number) => ({ workspaceId: "w", eventType: "comment.completed", payload: {
    id: "c", body: "Review", _webhook: { webhookEvent: "comment_updated", timestamp, issue: { id: "i" }, claims: { iat } },
  } });
  const first = await event.normalize(make("2026-12-01T00:00:00Z", 1));
  const retry = await event.normalize(make("2026-12-01T00:00:00Z", 2));
  const later = await event.normalize(make("2026-12-01T00:00:01Z", 2));
  assert.ok(first && retry && later);
  assert.equal(first.sourceId, retry.sourceId);
  assert.notEqual(first.sourceId, later.sourceId);
  const plain = await event.normalize({ ...make("2026-12-01T00:00:00Z", 1), eventType: "comment.updated", deliveryId: "fact" });
  const inferred = await event.normalize({ ...make("2026-12-01T00:00:00Z", 2), deliveryId: "fact" });
  assert.equal(plain?.sourceId, inferred?.sourceId);
  const created = await mcpEvents[0]!.normalize({ workspaceId: "w", eventType: "issue.completed", deliveryId: "batch", payload: {
    id: "i", _webhook: { webhookEvent: "jira:issue_created" },
  } });
  const deleted = await mcpEvents[0]!.normalize({ workspaceId: "w", eventType: "issue.completed", deliveryId: "batch", payload: {
    id: "i", _webhook: { webhookEvent: "jira:issue_deleted" },
  } });
  assert.ok(created && deleted);
  assert.notEqual(created.sourceId, deleted.sourceId);
});


test("large jira detail fits the envelope without altering match fields or identity", async () => {
  const body = '\"\\\n😀'.repeat(30000);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "large-event", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload[index === 0 ? "issue" : "comment"] as Record<string, unknown>;
    if (index === 0) (entity.fields as Record<string, unknown>).description = body;
    else entity.body = body;
    input.payload.changelog = { old: body };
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


test("oversized jira matching fields remain intact for the host to refuse", async () => {
  const selector = "x".repeat(1025);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", ...structuredClone(fixtures[index]) } as McpEventInput;
    const issue = input.payload.issue as Record<string, unknown>;
    issue.id = selector;
    if (index === 0) (issue.fields as Record<string, unknown>).description = "😀".repeat(30000);
    else (input.payload.comment as Record<string, unknown>).body = "😀".repeat(30000);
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


test("Jira detail projects raw and normalized entities without ingress or parent metadata", async () => {
  const comment = { id: "c", body: "Review", updated: "2026-12-01T00:00:00Z" };
  const issue = { id: "i", key: "ENG-1", fields: { summary: "Ship", project: { id: "p" } } };
  const event = mcpEvents[1]!;
  const raw = await event.normalize({ workspaceId: "w", eventType: "comment.updated", deliveryId: "same-fact", payload: { comment, issue } });
  const normalized = await event.normalize({ workspaceId: "w", eventType: "comment.completed", deliveryId: "same-fact", payload: {
    ...comment, issue,
    _connection: { connectionId: "transport-only" },
    _webhook: { webhookEvent: "comment_updated", claims: { aud: "verification-only" }, issue },
  } });
  assert.ok(raw && normalized);
  assert.deepEqual(raw.detail.entity, comment);
  assert.deepEqual(normalized.detail.entity, comment);
  assert.deepEqual(normalized.data, raw.data);
  assert.equal(normalized.sourceId, raw.sourceId);
  assert.doesNotMatch(JSON.stringify(normalized.detail), /verification-only|transport-only|_webhook|_connection/);
  const updated = await mcpEvents[0]!.normalize({ workspaceId: "w", eventType: "issue.updated", payload: {
    ...issue, _webhook: { claims: { aud: "verification-only" } }, _connection: { connectionId: "transport-only" },
  } });
  assert.ok(updated);
  assert.deepEqual(updated.detail.entity, issue);
});


test("jira details preserve all metadata at 65536 bytes and above", async () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const prefix = "stable-content-".repeat(30);
  const url = `https://example.test/${"u".repeat(900)}`;
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "boundary-fact", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload[index === 0 ? "issue" : "comment"] as Record<string, unknown>;
    const setBody = (body: string) => {
      if (index === 0) (entity.fields as Record<string, unknown>).description = body;
      else entity.body = body;
    };
    entity.self = url;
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
