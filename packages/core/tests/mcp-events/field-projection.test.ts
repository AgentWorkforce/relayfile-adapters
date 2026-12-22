import assert from "node:assert/strict";
import test from "node:test";
import { projectMcpEventFields } from "../../src/mcp-events/limits.js";

const entry = { filters: [{ argument: "selector", fields: ["id", "labels"] }] };

test("field projection omits over-length display strings and preserves source values", () => {
  for (const url of ["u".repeat(1024), "u".repeat(1025), "😀".repeat(256), "😀".repeat(256) + "x"]) {
    const values = { id: "i", labels: ["bug"], url, summary: "wake summary", agent: "inbox", text: "detail text" };
    const projected = projectMcpEventFields(entry, values);
    const omitted = new TextEncoder().encode(url).byteLength > 1024;
    assert.equal(Object.hasOwn(projected.fields, "url"), !omitted);
    if (!omitted) assert.equal(projected.fields.url, url);
    assert.equal(projected.truncated, omitted);
    assert.equal(projected.fields.labels, values.labels);
    for (const reserved of ["summary", "agent", "text"]) assert.equal(Object.hasOwn(projected.fields, reserved), false);
    assert.equal(values.url, url);
    assert.equal(values.summary, "wake summary");
  }
});

test("matching strings and label sets are unchanged and oversized matching fields are refused", () => {
  for (const count of [64, 65, 100, 128, 129]) {
    const labels = Array.from({ length: count }, (_, i) => `label-${i}`);
    const values = { id: "i", labels };
    if (count > 128) assert.throws(() => projectMcpEventFields(entry, values), error =>
      error instanceof RangeError && error.message === "fields: 128 items per list");
    else assert.equal(projectMcpEventFields(entry, values).fields.labels, labels);
    assert.equal(values.labels.length, count);
  }
  assert.throws(() => projectMcpEventFields(entry, { id: "x".repeat(1025) }), /1024 bytes per string/);
  assert.throws(() => projectMcpEventFields(entry, { labels: ["x".repeat(257)] }), /256 bytes per list item/);
  assert.throws(() => projectMcpEventFields(entry, { labels: Array(100).fill("x".repeat(100)) }), /8192 bytes/);
  assert.throws(() => projectMcpEventFields({ filters: [{ argument: "branchPrefix", fields: ["branch"] }] },
    { branch: "x".repeat(1025), url: "x".repeat(1025) }), /1024 bytes per string/);
});

test("declared summary and detail provenance combine with omitted fields", () => {
  for (const summaryTruncated of [false, true]) {
    for (const omitted of [false, true]) for (const detailTruncated of [false, true]) {
      const projected = projectMcpEventFields(entry, { id: "i", summary: "already short", url: "u".repeat(omitted ? 1025 : 1024) }, { summaryTruncated, detailTruncated });
      assert.equal(projected.truncated, summaryTruncated || detailTruncated || omitted);
      assert.equal(Object.hasOwn(projected.fields, "summaryTruncated"), false);
      assert.equal(Object.hasOwn(projected.fields, "truncated"), false);
    }
  }
});

test("projection refuses reserved truncated input before field quotas or omission", () => {
  for (const filters of [[], [{ argument: "bad", fields: ["truncated"] }]]) {
    for (const value of [true, false, null, undefined, "x".repeat(1025)]) {
      assert.throws(() => projectMcpEventFields({ filters }, { id: "i", truncated: value }), error =>
        error instanceof TypeError && error.message === "fields: truncated is reserved");
    }
  }
  const values = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`key${i}`, null]));
  const projected = projectMcpEventFields({ filters: [] }, values, { summaryTruncated: true });
  assert.equal(Object.keys(projected.fields).length, 32);
  assert.equal(projected.truncated, true);
  assert.equal(Object.hasOwn(projected.fields, "truncated"), false);
});

test("record reference URL is retained at 4096 and omitted at 4097 without changing identity", () => {
  const id = "i".repeat(512);
  for (const url of ["u".repeat(4096), "u".repeat(4097), "😀".repeat(2048), "😀".repeat(2048) + "x"]) {
    const recordRef = Object.freeze({ id, path: "/provider/full-record", url });
    const detail = { url, id, text: "full record" };
    const omitted = url.length > 4096;
    for (const summaryTruncated of [false, true]) {
      const result = projectMcpEventFields(entry, { id: "i" }, { recordRef, summaryTruncated });
      assert.deepEqual(result.recordRef, { id, path: recordRef.path, ...(!omitted ? { url } : {}) });
      assert.equal(result.truncated, summaryTruncated || omitted);
      assert.equal(Object.hasOwn(result.fields, "recordRef"), false);
      assert.equal(Object.hasOwn(result.fields, "truncated"), false);
      assert.equal(detail.url, url);
      assert.equal(recordRef.url, url);
      assert.notEqual(result.recordRef, recordRef);
    }
  }
  assert.equal(Object.hasOwn(projectMcpEventFields(entry, { id: "i" }), "recordRef"), false);
});
