import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import { mcpEvents } from "../src/mcp-events.js";
import { exceededMcpEventDetailLimit, exceededMcpEventFieldLimit, projectMcpEventFields } from "@relayfile/adapter-core/mcp-events";
import type { McpEventInput } from "@relayfile/adapter-core/mcp-events";
const fixtures = [
  {
    eventType: "merge_request.open",
    payload: {
      object_kind: "merge_request",
      project: { path_with_namespace: "Team/Repo" },
      object_attributes: {
        iid: 42,
        title: "Ship it",
        description: "Review me",
        updated_at: "2026-12-01T00:00:00Z",
      },
      user: { username: "k" },
    },
  },
];
const expected = [
  {
    project: "Team/Repo",
    mergeRequest: 42,
    action: "open",
    title: "Ship it",
    url: null,
    actor: "k",
    connectionId: "c",
    summary: "k opened Team/Repo!42: Ship it",
    agent: "inbox",
  },
];
for (const [index, event] of mcpEvents.entries()) {
  test(`${event.definition.name} golden schemas, matching, summaries and detail`, async () => {
    const ajv = new Ajv({ strict: false });
    const args = event.parseArguments({
      project: "Team/Repo",
      mergeRequest: 42,
    });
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
    assert.equal(
      event.matches({ project: "elsewhere/repo" }, occurrence.data),
      false,
    );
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
      assert.equal(
        event.summarize(occurrence),
        "k opened Team/Repo!42: Ship it",
      );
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
      object_attributes: {
        ...(input.payload.object_attributes as Record<string, unknown>),
        iid: 43,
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


test("gitlab action filters reject non-string values", () => {
  for (const event of mcpEvents) {
    for (const invalid of [["update"], { toString: () => "update" }, null, 1, true]) {
      assert.throws(() => event.parseArguments({ ...{ project: "Team/Repo" }, actions: [invalid] }), /actions/);
    }
  }
});


test("large gitlab detail fits the envelope without altering match fields or identity", async () => {
  const body = '\"\\\n😀'.repeat(30000);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "large-event", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload.object_attributes as Record<string, unknown>;
    entity.description = body;
    input.payload.changes = { old: body };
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
    assert.equal(occurrence.data.title, "Ship it");
  }
});


test("oversized gitlab matching fields remain intact for the host to refuse", async () => {
  const selector = "Team/" + "x".repeat(1025);
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", ...structuredClone(fixtures[index]) } as McpEventInput;
    (input.payload.project as Record<string, unknown>).path_with_namespace = selector;
    (input.payload.object_attributes as Record<string, unknown>).description = "😀".repeat(30000);
    const occurrence = await event.normalize(input);
    assert.ok(occurrence);
    assert.equal(occurrence.data.project, selector);
    assert.equal(occurrence.match.project, selector);
    assert.equal(exceededMcpEventFieldLimit(occurrence.match), "fields: 1024 bytes per string");
    assert.throws(() => projectMcpEventFields(event, occurrence.data), /1024 bytes per string/);
    assert.equal(exceededMcpEventDetailLimit(occurrence.detail), null);
    assert.equal(occurrence.detail.truncated, true);
    assert.equal(occurrence.detail.project, selector);
  }
});


test("gitlab details preserve all metadata at 65536 bytes and above", async () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  const prefix = "stable-content-".repeat(30);
  const url = `https://example.test/${"u".repeat(900)}`;
  for (const [index, event] of mcpEvents.entries()) {
    const input = { workspaceId: "w", connectionId: "c", deliveryId: "boundary-fact", ...structuredClone(fixtures[index]) } as McpEventInput;
    const entity = input.payload.object_attributes as Record<string, unknown>;
    const setBody = (body: string) => { entity.description = body; };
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
