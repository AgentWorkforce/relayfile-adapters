import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  NOTION_PAGE_CONTENT_MAX_BYTES,
  notionPageUpdatedMcpEvent as event,
  notionId,
} from "./mcp-events.js";
const pageId = "0123456789abcdef0123456789abcdef";
const databaseId = "1123456789abcdef0123456789abcdef";
const record = {
  id: pageId,
  title: "Launch plan",
  last_edited_time: "2026-12-01T00:00:00Z",
  content: "Full fetched page content",
};
const input = {
  workspaceId: "w",
  connectionId: "notion-a",
  eventType: "page.content_updated",
  payload: record,
};
test("Notion golden payload, schemas and fetched-page detail match Cloud", async () => {
  const args = event.parseArguments({
    page: `https://www.notion.so/Launch-${pageId}?view=1`,
    connectionId: "notion-a",
  });
  assert.deepEqual(args, { page: pageId, connectionId: "notion-a" });
  const occurrence = await event.normalize(input);
  assert.ok(occurrence);
  assert.deepEqual(event.payload(occurrence, "events-agent"), {
    pageId,
    databaseId: null,
    connectionId: "notion-a",
    url: null,
    eventType: "page.content_updated",
    agent: "events-agent",
    summary: "Updated: Launch plan",
  });
  const ajv = new Ajv2020({ strict: false });
  assert.ok(ajv.compile(event.definition.inputSchema)(args));
  assert.ok(
    ajv.compile(event.definition.payloadSchema)(
      event.payload(occurrence, "events-agent"),
    ),
  );
  const snapshot = event.detail(occurrence).record as Record<string, unknown>;
  assert.equal(snapshot.id, pageId);
  assert.equal(snapshot.content, record.content);
  assert.equal(snapshot.truncated, false);
  assert.equal(event.detail(occurrence).sourceTimestamped, true);
  assert.equal(
    occurrence.occurredAt?.toISOString(),
    "2026-12-01T00:00:00.000Z",
  );
  assert.ok(event.matches(args, occurrence.data));
  assert.equal(
    event.matches({ ...args, connectionId: "other" }, occurrence.data),
    false,
  );
});
test("Notion UUID/URL canonicalization, AND filters and invalid inputs", async () => {
  assert.equal(notionId("01234567-89ab-cdef-0123-456789abcdef"), pageId);
  assert.equal(
    notionId(`https://team.notion.site/Launch-${pageId}`, true),
    pageId,
  );
  assert.equal(notionId(`https://notion.so.evil.test/${pageId}`, true), null);
  for (const args of [
    {},
    { page: "bad" },
    { page: `https://example.com/${pageId}` },
    { database: "bad" },
    { page: pageId, unknown: true },
  ])
    assert.throws(() => event.parseArguments(args));
  const args = event.parseArguments({ page: pageId, database: databaseId });
  const occurrence = await event.normalize({
    ...input,
    payload: { ...record, parent: { database_id: databaseId } },
  });
  assert.ok(occurrence);
  assert.ok(event.matches(args, occurrence.data));
  assert.equal(
    event.matches({ ...args, page: databaseId }, occurrence.data),
    false,
  );
  assert.equal(
    event.matches({ ...args, database: pageId }, occurrence.data),
    false,
  );
});
test("Notion stable source identity preserves Cloud parity and connection/workspace isolation", async () => {
  const occurrence = await event.normalize(input);
  assert.ok(occurrence);
  const identity = `${pageId}:page.content_updated:2026-12-01T00:00:00Z`;
  const hash = createHash("sha256")
    .update(JSON.stringify(["w", "notion-a", identity]))
    .digest("hex")
    .slice(0, 40);
  assert.equal(occurrence.sourceId, `notion:${hash}`);
  assert.equal((await event.normalize(input))?.sourceId, occurrence.sourceId);
  assert.notEqual(
    (await event.normalize({ ...input, connectionId: "notion-b" }))?.sourceId,
    occurrence.sourceId,
  );
  assert.notEqual(
    (await event.normalize({ ...input, workspaceId: "other" }))?.sourceId,
    occurrence.sourceId,
  );
  assert.equal(
    await event.normalize({ ...input, payload: { id: pageId } }),
    null,
  );
  assert.equal(
    await event.normalize({ ...input, eventType: "page.deleted" }),
    null,
  );
  assert.equal(
    await event.normalize({ ...input, connectionId: undefined }),
    null,
  );
  assert.equal(
    await event.normalize({ ...input, payload: { id: "invalid" } }),
    null,
  );
  assert.ok(
    await event.normalize({
      ...input,
      payload: { id: pageId },
      timestamp: "2026-12-01T00:00:00Z",
    }),
  );
});
test("Notion title summary preserves emoji boundaries and distinguishes created pages", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: { ...record, title: "x".repeat(189) + "😀tail" },
  });
  assert.ok(occurrence);
  const summary = event.summarize(occurrence);
  assert.equal(
    new TextDecoder().decode(new TextEncoder().encode(summary)),
    summary,
  );
  assert.ok(Array.from(summary).length <= 200);
  const created = await event.normalize({
    ...input,
    eventType: "page.created",
  });
  assert.equal(created?.data.summary, "Created: Launch plan");
});

test("Formatted Notion titles retain whitespace at rich-text boundaries", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: {
      ...record,
      title: undefined,
      properties: {
        Name: {
          type: "title",
          title: [{ plain_text: "Launch " }, { plain_text: "plan" }],
        },
      },
    },
  });
  assert.ok(occurrence);
  assert.equal(event.summarize(occurrence), "Updated: Launch plan");
});

test("Whitespace-only Notion titles use the untitled fallback", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: {
      ...record,
      title: undefined,
      properties: { Name: { type: "title", title: [{ plain_text: " " }] } },
    },
  });
  assert.ok(occurrence);
  assert.equal(event.summarize(occurrence), "Updated: Untitled");
});

test("Notion database-view URLs select the page query and reject invalid page queries", () => {
  assert.equal(
    notionId(
      `https://www.notion.so/acme/${databaseId}?v=view&p=${pageId}`,
      true,
    ),
    pageId,
  );
  assert.equal(
    notionId(`https://www.notion.so/acme/${databaseId}?p=invalid`, true),
    null,
  );
});
test("Notion bounded snapshots omit arbitrary properties and preserve valid text", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: {
      ...record,
      title: "😀".repeat(2100),
      content: "x".repeat(70000),
      properties: { private: { data: "unbounded" } },
      parent: {
        type: "database_id",
        database_id: databaseId,
        extra: "omitted",
      },
    },
  });
  assert.ok(occurrence);
  const snapshot = event.detail(occurrence).record as Record<string, unknown>;
  assert.ok(new TextEncoder().encode(String(snapshot.content)).byteLength < NOTION_PAGE_CONTENT_MAX_BYTES);
  assert.ok(new TextEncoder().encode(JSON.stringify(event.detail(occurrence))).byteLength <= 65536);
  assert.equal(snapshot.truncated, true);
  assert.equal(snapshot.properties, undefined);
  assert.ok(Array.from(String(snapshot.title)).length <= 2000);
  assert.equal((snapshot.parent as Record<string, unknown>).extra, undefined);
  assert.equal(Array.from(event.summarize(occurrence)).length, 200);
  assert.equal(
    event.payload(occurrence, "inbox").summary,
    event.summarize(occurrence),
  );
  const repaired = await event.normalize({
    ...input,
    payload: { ...record, content: "cut \ud83d\u0000" },
  });
  assert.ok(repaired);
  const text = String(
    (event.detail(repaired).record as Record<string, unknown>).content,
  );
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(text)), text);
  assert.equal(text.includes("\u0000"), false);
});
test("Notion native occurrence time stabilizes identity across fetched revisions", async () => {
  const first = await event.normalize({
    ...input,
    timestamp: "2026-11-01T00:00:00Z",
  });
  assert.ok(first);
  const retry = await event.normalize({
    ...input,
    timestamp: "2026-11-01T00:00:00Z",
    payload: { ...record, last_edited_time: "2026-12-02T00:00:00Z" },
  });
  assert.ok(retry);
  assert.equal(first.sourceId, retry.sourceId);
  assert.notEqual(
    (await event.normalize({ ...input, timestamp: "2026-11-02T00:00:00Z" }))
      ?.sourceId,
    first.sourceId,
  );
  assert.equal(
    await event.normalize({ ...input, eventType: "page.locked" }),
    null,
  );
  assert.equal(
    await event.normalize({ ...input, eventType: "page.unlocked" }),
    null,
  );
});


test("Notion title-only truncation reports incomplete detail at the code-point boundary", async () => {
  for (const length of [2000, 2001]) {
    const occurrence = await event.normalize({ ...input, payload: { ...record, title: "😀".repeat(length), content: "short" } });
    assert.ok(occurrence);
    const snapshot = event.detail(occurrence).record as Record<string, unknown>;
    assert.equal(Array.from(String(snapshot.title)).length, 2000);
    assert.equal(snapshot.content, "short");
    assert.equal(snapshot.truncated, length > 2000);
  }
});


test("Notion whole-detail budget counts Unicode metadata and JSON escaping", async () => {
  for (const content of ['"\n\\'.repeat(30000), '😀'.repeat(20000)]) {
    const occurrence = await event.normalize({ ...input, deliveryId: "d".repeat(1000), payload: {
      ...record, title: "😀".repeat(2100), url: "https://notion.so/" + "a".repeat(3000), content,
    } });
    assert.ok(occurrence);
    const detail = event.detail(occurrence);
    const snapshot = detail.record as Record<string, unknown>;
    assert.ok(new TextEncoder().encode(JSON.stringify(detail)).byteLength <= 65536);
    assert.equal(snapshot.truncated, true);
    assert.ok(content.startsWith(String(snapshot.content)));
    assert.equal(new TextDecoder().decode(new TextEncoder().encode(String(snapshot.content))), snapshot.content);
    assert.equal(String(detail.deliveryId).length, 1000);
  }
});

test("Notion detail preserves identities, URL and selectors on both sides of the byte boundary", async () => {
  const url = `https://www.notion.so/${"u".repeat(900)}`;
  const metadata = { ...input, deliveryId: "d".repeat(1000), payload: {
    ...record, url, content: "", parent: { database_id: databaseId },
  } };
  const empty = await event.normalize(metadata);
  assert.ok(empty);
  const exact = "x".repeat(65536 - new TextEncoder().encode(JSON.stringify(empty.detail)).byteLength);
  for (const content of [exact, `${exact}😀`]) {
    const occurrence = await event.normalize({ ...metadata, payload: { ...metadata.payload, content } });
    assert.ok(occurrence);
    const detail = occurrence.detail;
    const snapshot = detail.record as Record<string, unknown>;
    assert.ok(new TextEncoder().encode(JSON.stringify(detail)).byteLength <= 65536);
    for (const [key, value] of Object.entries(occurrence.data)) assert.deepEqual(detail[key], value, key);
    assert.equal(detail.pageId, pageId);
    assert.equal(snapshot.id, pageId);
    assert.equal(detail.databaseId, databaseId);
    assert.equal(snapshot.database_id, databaseId);
    assert.equal(detail.url, url);
    assert.equal(snapshot.url, url);
    assert.equal(detail.deliveryId, metadata.deliveryId);
    assert.equal(snapshot.truncated, content !== exact);
    assert.equal(snapshot.content, exact);
    assert.doesNotMatch(String(snapshot.content), /[\uD800-\uDFFF]/u);
  }
});
