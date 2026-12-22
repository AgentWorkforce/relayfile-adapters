import assert from "node:assert/strict";
import test from "node:test";
import { MCP_EVENT_REGISTRY, EVENT_LIMITS } from "./index.js";

test("normalized GitHub issues retain 64, 65 and 100 labels; 129 is refused", async () => {
  assert.equal(EVENT_LIMITS.listItems, 128);
  const entry = MCP_EVENT_REGISTRY.get("github.issue")!;
  for (const count of [64, 65, 100, 129]) {
    const labels = Array.from({ length: count }, (_, i) => ({ name: `label-${i}` }));
    const occurrence = await entry.declaration.normalize({ workspaceId: "w", eventType: "issues.opened", payload: {
      repository: { full_name: "acme/api" }, action: "opened", issue: { number: 42, title: "Ship", labels },
    } });
    assert.ok(occurrence);
    if (count > 128) assert.throws(() => entry.projectFields(occurrence.data), /128 items per list/);
    else {
      const projected = entry.projectFields(occurrence.data);
      assert.deepEqual(projected.fields.labels, labels.map(label => label.name));
      assert.equal(projected.truncated, false);
      assert.ok(entry.matches(entry.parseFilters({ repo: "acme/api", labels: [`label-${count - 1}`] }), projected.fields));
    }
    assert.equal((occurrence.data.labels as string[]).length, count);
  }
});

test("normalized Notion URLs are kept at 1024 bytes and omitted above without cutting detail", async () => {
  const entry = MCP_EVENT_REGISTRY.get("notion.page.updated")!;
  const pageId = "0123456789abcdef0123456789abcdef";
  for (const length of [1024, 1025, 3000]) {
    const url = "https://notion.so/" + "u".repeat(length - "https://notion.so/".length);
    const occurrence = await entry.declaration.normalize({ workspaceId: "w", connectionId: "n", eventType: "page.content_updated",
      payload: { id: pageId, title: "Launch plan", url, content: "full content", last_edited_time: "2026-12-01T00:00:00Z" } });
    assert.ok(occurrence);
    const projected = entry.projectFields(occurrence.data);
    assert.equal(Object.hasOwn(projected.fields, "url"), length <= 1024);
    assert.equal(projected.truncated, length > 1024);
    if (length <= 1024) assert.equal(projected.fields.url, url);
    assert.equal(occurrence.data.url, url);
    assert.equal(occurrence.detail.url, url);
    assert.equal((occurrence.detail.record as Record<string, unknown>).url, url);
    assert.ok(entry.matches(entry.parseFilters({ page: pageId, connectionId: "n" }), projected.fields));
  }
});

test("registry projection rejects a reserved field without treating it as presentation evidence", () => {
  for (const entry of MCP_EVENT_REGISTRY.list()) {
    for (const truncated of [true, false]) {
      assert.throws(() => entry.projectFields({ truncated }), error =>
        error instanceof TypeError && error.message === "fields: truncated is reserved");
    }
    const projected = entry.projectFields({}, { summaryTruncated: true });
    assert.equal(projected.truncated, true);
    assert.equal(Object.hasOwn(projected.fields, "truncated"), false);
  }
});

test("registry reference projection keeps the full Notion URL in detail", async () => {
  assert.equal(EVENT_LIMITS.recordRefUrlChars, 4096);
  const entry = MCP_EVENT_REGISTRY.get("notion.page.updated")!;
  const pageId = "0123456789abcdef0123456789abcdef";
  for (const length of [4096, 4097]) {
    const url = "https://notion.so/" + "u".repeat(length - "https://notion.so/".length);
    const occurrence = await entry.declaration.normalize({ workspaceId: "w", connectionId: "n", eventType: "page.content_updated",
      payload: { id: pageId, title: "Short", url, content: "Full record", last_edited_time: "2026-12-01T00:00:00Z" } });
    assert.ok(occurrence);
    const recordRef = { id: pageId, url };
    const result = entry.projectFields(occurrence.data, { ...occurrence, recordRef });
    assert.deepEqual(result.recordRef, { id: pageId, ...(length <= 4096 ? { url } : {}) });
    assert.equal(result.truncated, true, "the field URL already exceeds its independent byte bound");
    assert.equal(occurrence.data.url, url);
    assert.equal(occurrence.detail.url, url);
    assert.equal((occurrence.detail.record as Record<string, unknown>).url, url);
    assert.equal(recordRef.url, url);
    assert.ok(entry.matches(entry.parseFilters({ page: pageId }), result.fields));
  }
});
