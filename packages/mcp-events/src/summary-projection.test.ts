import assert from "node:assert/strict";
import test from "node:test";
import { MCP_EVENT_REGISTRY, type McpEventInput } from "./index.js";

const repository = { full_name: "acme/api" };
const pageId = "0123456789abcdef0123456789abcdef";
const input = (eventType: string, payload: Record<string, unknown>): McpEventInput => ({
  workspaceId: "w", connectionId: "c", deliveryId: "fact", eventType, payload,
});
const cases: [string, (text: string) => McpEventInput][] = [
  ["github.pull_request", text => input("pull_request.opened", { repository, action: "opened", pull_request: { number: 1, title: text } })],
  ["github.issue", text => input("issues.opened", { repository, action: "opened", issue: { number: 1, title: text } })],
  ["github.branch", text => input("push", { repository, ref: "refs/heads/main", created: true, sender: { login: text } })],
  ["slack.message.created", text => input("message.created", { channel: "C12345678", ts: "1700000000.0001", text })],
  ["notion.page.updated", title => input("page.content_updated", { id: pageId, title, last_edited_time: "2026-12-01T00:00:00Z" })],
  ["linear.issue", title => input("issue.update", { type: "Issue", action: "update", data: { id: "i", identifier: "ENG-1", title, projectId: "p" } })],
  ["linear.comment", body => input("comment.create", { type: "Comment", action: "create", data: { id: "c", issueId: "i", body, issue: { id: "i", projectId: "p" } } })],
  ["jira.issue", summary => input("issue.updated", { issue: { id: "i", key: "ENG-1", fields: { summary, project: { id: "p" } } } })],
  ["jira.comment", body => input("comment.created", { comment: { id: "c", body }, issue: { id: "i", fields: { project: { id: "p" } } } })],
  ["gitlab.merge_request", title => input("merge_request.open", { object_kind: "merge_request", project: { path_with_namespace: "acme/api" }, object_attributes: { iid: 1, title } })],
];

for (const [name, make] of cases) {
  test(`${name}: summary at 200 is unmarked; 201 is shortened and marks only envelope`, async () => {
    const entry = MCP_EVENT_REGISTRY.get(name)!;
    const baseline = await entry.declaration.normalize(make("x"));
    assert.ok(baseline);
    const prefixLength = String(baseline.data.summary).length - 1;
    for (const length of [200, 201]) {
      const occurrence = await entry.declaration.normalize(make("x".repeat(length - prefixLength)));
      assert.ok(occurrence);
      const dataBefore = structuredClone(occurrence.data);
      const detailBefore = structuredClone(occurrence.detail);
      assert.equal(String(occurrence.data.summary).length, 200);
      assert.equal(occurrence.summaryTruncated, length > 200);
      const projected = entry.projectFields(occurrence.data, occurrence);
      assert.equal(projected.truncated, length > 200);
      assert.equal(Object.hasOwn(projected.fields, "truncated"), false);
      const envelope = { fields: projected.fields, ...(projected.truncated ? { truncated: true } : {}) };
      assert.equal(Object.hasOwn(envelope, "truncated"), length > 200);
      assert.notEqual(occurrence.detail.truncated, true);
      assert.deepEqual(occurrence.data, dataBefore);
      assert.deepEqual(occurrence.detail, detailBefore);
      assert.equal(entry.declaration.payload(occurrence, "inbox").summary, occurrence.data.summary);
    }
  });
}

test("detail truncation is reported at the root without changing detail metadata", async () => {
  const entry = MCP_EVENT_REGISTRY.get("notion.page.updated")!;
  const occurrence = await entry.declaration.normalize(input("page.content_updated", {
    id: pageId, title: "Short", content: "😀".repeat(40000), last_edited_time: "2026-12-01T00:00:00Z",
  }));
  assert.ok(occurrence);
  assert.equal((occurrence.detail.record as Record<string, unknown>).truncated, true);
  assert.equal(occurrence.summaryTruncated, false);
  assert.equal(occurrence.detailTruncated, true);
  assert.equal(entry.projectFields(occurrence.data, occurrence).truncated, true);
  assert.equal(entry.projectFields({ ...occurrence.data, url: "u".repeat(1025) }, occurrence).truncated, true);
});
