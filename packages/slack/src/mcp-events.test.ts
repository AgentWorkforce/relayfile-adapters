import assert from "node:assert/strict";
import { normalizeSlackWebhook } from "./webhook-normalizer.js";
import { createHash } from "node:crypto";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import {
  slackMessageCreatedMcpEvent as event,
  parseSlackMessageCreatedArguments,
  matchesSlackMessageCreatedFilter,
} from "./mcp-events.js";
const payload = {
  channel: "C123",
  channelName: "product-updates",
  ts: "1780648879.968049",
  text: "A launch update",
  user: "U234",
  _webhook: { eventType: "message.created" },
};
const input = {
  workspaceId: "w",
  connectionId: "install-1",
  eventType: "message.created",
  payload,
};
test("Slack golden payload, schemas, filters and separate detail", async () => {
  const ajv = new Ajv({ strict: false });
  const args = event.parseArguments({ channel: "#Product-Updates" });
  assert.deepEqual(args, { channel: "product-updates" });
  assert.ok(ajv.compile(event.definition.inputSchema)(args));
  const occurrence = await event.normalize(input);
  assert.ok(occurrence);
  const wake = event.payload(occurrence, "inbox");
  assert.deepEqual(wake, {
    channel: "C123",
    channelName: "product-updates",
    messageId: payload.ts,
    mention: false,
    connectionId: "install-1",
    threadId: null,
    from: "U234",
    summary: "A launch update",
    agent: "inbox",
  });
  assert.ok(ajv.compile(event.definition.payloadSchema)(wake));
  assert.equal(event.detail(occurrence).text, payload.text);
  assert.equal(event.matches(args, occurrence.data), false);
  assert.ok(event.matches({ ...args, channelId: "C123" }, occurrence.data));
  assert.equal(event.matches({ channel: "other" }, occurrence.data), false);
  assert.ok(
    matchesSlackMessageCreatedFilter(
      { channel: "old-name", channelId: "C123" },
      { channel: "C123" },
    ),
  );
  for (const args of [{ channel: "#" }, { channel: "C123", team: "T1" }])
    assert.throws(() => parseSlackMessageCreatedArguments(args));
});
test("Slack stable installation/channel/timestamp identity dedupes retry and app mention", async () => {
  const first = await event.normalize(input);
  assert.ok(first);
  const expected = createHash("sha256")
    .update(`install-1:C123:${payload.ts}`)
    .digest("hex")
    .slice(0, 40);
  assert.equal(event.sourceId(first), `slack:${expected}`);
  assert.equal(
    (await event.normalize({ ...input, deliveryId: "retry" }))?.sourceId,
    first.sourceId,
  );
  assert.equal(
    (
      await event.normalize({
        ...input,
        eventType: "app_mention",
        payload: { ...payload, _webhook: { eventType: "app_mention" } },
      })
    )?.sourceId,
    first.sourceId,
  );
  assert.notEqual(
    (await event.normalize({ ...input, connectionId: "install-2" }))?.sourceId,
    first.sourceId,
  );
  assert.equal(
    await event.normalize({
      ...input,
      eventType: "message.updated",
      payload: { ...payload, _webhook: { eventType: "message.updated" } },
    }),
    null,
  );
  assert.equal(await event.normalize({ ...input, payload: {} }), null);
  const long = await event.normalize({
    ...input,
    payload: { ...payload, text: "x".repeat(300) },
  });
  assert.ok(long);
  assert.equal(event.summarize(long).length, 200);
});

test("Slack native mention and connection filters match independently", async () => {
  const args = event.parseArguments({
    channel: "C123",
    mention: true,
    connectionId: "install-1",
  });
  const plain = await event.normalize(input);
  assert.ok(plain);
  assert.equal(event.matches(args, plain.data), false);
  for (const eventType of ["app_mention", "app.mention"]) {
    const mention = await event.normalize({
      ...input,
      eventType,
      payload: { ...payload, _webhook: { eventType } },
    });
    assert.ok(mention);
    assert.ok(event.matches(args, mention.data));
    assert.equal(
      event.matches({ ...args, connectionId: "other" }, mention.data),
      false,
    );
  }
  assert.deepEqual(event.parseArguments({ channel: "C123", mention: false }), {
    channel: "c123",
  });
});

test("Slack summary preserves emoji at the storage boundary", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: { ...payload, text: "x".repeat(198) + "😀tail" },
  });
  assert.ok(occurrence);
  assert.equal(event.summarize(occurrence), "x".repeat(198) + "…");
});

test("Slack mention evidence is native, never inferred from message text", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: { ...payload, text: "<@APP> hello" },
  });
  assert.ok(occurrence);
  assert.equal(occurrence.data.mention, false);
  assert.equal(
    event.matches(
      event.parseArguments({ channel: "C123", mention: true }),
      occurrence.data,
    ),
    false,
  );
});

test("Slack declaration consumes actual adapter output and suppresses membership notices", async () => {
  for (const type of ["message", "app_mention"]) {
    const normalized = normalizeSlackWebhook({
      type: "event_callback",
      team_id: "T1",
      event_id: "Ev1",
      event_time: 1780648879,
      event: {
        type,
        channel: "C123",
        ts: payload.ts,
        text: "hello",
        user: "U1",
      },
    });
    const occurrence = await event.normalize({
      workspaceId: "w",
      connectionId: "c",
      ...normalized,
    });
    assert.ok(occurrence);
    assert.equal(occurrence.data.mention, type === "app_mention");
  }
  for (const subtype of [
    "channel_join",
    "channel_leave",
    "group_join",
    "group_leave",
    "channel_topic",
  ]) {
    assert.equal(
      await event.normalize({ ...input, payload: { ...payload, subtype } }),
      null,
    );
  }
  assert.ok(
    await event.normalize({
      ...input,
      payload: { ...payload, subtype: "bot_message" },
    }),
  );
});

test("Slack channel-name resolution persists an ID for actual name-free events", async () => {
  const args = await event.resolveArguments(
    { channel: "#Product-Updates", mention: true, connectionId: "install-1" },
    async (query) => {
      assert.deepEqual(query, {
        channel: "product-updates",
        connectionId: "install-1",
      });
      return { id: "C12345678" };
    },
  );
  assert.deepEqual(args, {
    channel: "product-updates",
    mention: true,
    connectionId: "install-1",
    channelId: "c12345678",
  });
  const normalized = normalizeSlackWebhook({
    type: "event_callback",
    team_id: "T1",
    event_id: "Ev1",
    event_time: 1780648879,
    event: {
      type: "app_mention",
      channel: "C12345678",
      ts: payload.ts,
      text: "hello",
      user: "U1",
    },
  });
  const occurrence = await event.normalize({
    workspaceId: "w",
    connectionId: "install-1",
    ...normalized,
  });
  assert.ok(occurrence);
  assert.equal(occurrence.data.channelName, null);
  assert.ok(event.matches(JSON.parse(JSON.stringify(args)), occurrence.data));
});
test("Slack resolution preserves ID arguments and rejects injected fields", async () => {
  const args = await event.resolveArguments(
    { channel: "C12345678" },
    async (query) => {
      assert.equal(query.channel, "c12345678");
      return { id: "C12345678" };
    },
  );
  assert.deepEqual(args, { channel: "c12345678" });
  await assert.rejects(
    event.resolveArguments(
      { channel: "#updates", channelId: "COTHER" },
      async () => ({ id: "C12345678" }),
    ),
    /Unknown argument/,
  );
  await assert.rejects(
    event.resolveArguments({ channel: "#missing" }, async () => null),
    /could not be resolved/,
  );
});

test("Slack names that resemble IDs still use the scoped resolver", async () => {
  for (const channel of ["#general2026", "general2026"]) {
    let called = false;
    const args = await event.resolveArguments({ channel }, async (query) => {
      called = true;
      assert.equal(query.channel, "general2026");
      return { id: "C12345678" };
    });
    assert.ok(called);
    assert.equal(args.channelId, "c12345678");
    assert.ok(event.matches(args, { channel: "C12345678" }));
  }
});
