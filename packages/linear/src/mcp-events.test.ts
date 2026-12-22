import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import { mcpEvents } from "./mcp-events.js";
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
