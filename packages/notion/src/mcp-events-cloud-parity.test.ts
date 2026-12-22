import assert from "node:assert/strict";
import test from "node:test";
import { notionPageUpdatedMcpEvent } from "./mcp-events.js";

// Golden pure-helper output from independently reviewed Cloud#7195 at 09ff8d0d.
// notion-page.ts blob: 5a540ccf07aed74d971023748538622e546cc7a6.
const pageId = "0123456789abcdef0123456789abcdef";
const input = {
  workspaceId: "w", connectionId: "notion-a", eventType: "page.content_updated",
  timestamp: "2026-11-01T00:00:00Z",
};
function cloudReference(title: string, content: string) {
  const summary = title.length > 200 ? `Updated: ${"x".repeat(190)}…` : `Updated: ${title}`;
  const data = { pageId, databaseId: null, connectionId: "notion-a", url: null, eventType: "page.content_updated", summary };
  return {
    sourceId: "notion:c5c70080c8bfafd0e82ebd1adf49e944191a41ba",
    occurredAt: "2026-11-01T00:00:00.000Z",
    data,
    detail: { ...data, record: { id: pageId, title: title.slice(0, 2000), url: null,
      database_id: null, last_edited_time: "2026-12-01T00:00:00Z", parent: null,
      content: content.slice(0, 65536), truncated: content.length > 65536,
      archived: false, in_trash: false,
    }, deliveryId: null, sourceTimestamped: true },
  };
}

test("Cloud parity has an explicit exception for title-only truncation (cloud#7194)", async () => {
  const title = "x".repeat(2001), content = "short";
  const reference = cloudReference(title, content);
  assert.equal(reference.detail.record.truncated, false);
  const occurrence = await notionPageUpdatedMcpEvent.normalize({ ...input, payload: {
    id: pageId, title, content, last_edited_time: "2026-12-01T00:00:00Z",
  } });
  assert.ok(occurrence);
  // Intentional difference: Cloud does not mark a cut title; the adapter does.
  reference.detail.record.truncated = true;
  assert.deepEqual({ sourceId: occurrence.sourceId, occurredAt: occurrence.occurredAt?.toISOString(), data: occurrence.data, detail: occurrence.detail }, reference);
});

test("Cloud parity bounds the complete detail instead of content alone", async () => {
  const title = "Launch plan", content = "x".repeat(70000);
  const reference = cloudReference(title, content);
  const occurrence = await notionPageUpdatedMcpEvent.normalize({ ...input, payload: {
    id: pageId, title, content, last_edited_time: "2026-12-01T00:00:00Z",
  } });
  assert.ok(occurrence);
  const actual = (occurrence.detail.record as Record<string, unknown>).content as string;
  assert.ok(reference.detail.record.content.startsWith(actual));
  assert.ok(actual.length < reference.detail.record.content.length);
  assert.ok(new TextEncoder().encode(JSON.stringify(occurrence.detail)).byteLength <= 65536);
  // Intentional envelope-compatibility difference; matching and source identity agree.
  reference.detail.record.content = actual;
  assert.deepEqual({ sourceId: occurrence.sourceId, occurredAt: occurrence.occurredAt?.toISOString(), data: occurrence.data, detail: occurrence.detail }, reference);
});

test("Cloud URL clipping is an explicit exception until the fields ruling is adopted (cloud#7194)", async () => {
  const url = `https://notion.so/${"u".repeat(3000)}`;
  const reference = cloudReference("Launch plan", "short");
  const occurrence = await notionPageUpdatedMcpEvent.normalize({ ...input, payload: {
    id: pageId, title: "Launch plan", content: "short", url, last_edited_time: "2026-12-01T00:00:00Z",
  } });
  assert.ok(occurrence);
  assert.ok(url.length > 2048);
  assert.equal(occurrence.data.url, url);
  assert.equal(occurrence.detail.url, url);
  assert.equal((occurrence.detail.record as Record<string, unknown>).url, url);
  // The reviewed Cloud helper clips URL strings to 2048 code points. The new
  // fields policy preserves full URLs in detail and omits oversized wire fields.
  assert.equal(occurrence.sourceId, reference.sourceId);
  assert.deepEqual({ ...occurrence.data, url: null }, reference.data);
});
