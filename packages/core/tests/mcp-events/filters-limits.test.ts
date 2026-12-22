import assert from "node:assert/strict";
import test from "node:test";
import { RELAY_CONTROL_FIXTURE } from "./relay-control.fixture.js";
import { MCP_EVENT_CATALOG } from "../../src/mcp-events/catalog.generated.js";
import { matchesMcpEventFilters } from "../../src/mcp-events/filters.js";
import { EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS, exceededMcpEventFieldLimit, exceededMcpEventDetailLimit } from "../../src/mcp-events/limits.js";
import type { McpEventFilterRule } from "../../src/mcp-events/types.js";

test("catalogue filter data agrees with relay-control's reviewed reference shape", () => {
  const fixture = RELAY_CONTROL_FIXTURE;
  for (const [name, expected] of Object.entries(fixture.events)) {
    const entry = MCP_EVENT_CATALOG.find(entry => entry.definition.name === name);
    assert.ok(entry, name);
    assert.deepEqual({ providerId: entry.providerId, filters: entry.filters,
      ...("upgradable" in entry ? { upgradable: entry.upgradable } : {}),
    }, expected, name);
  }
  assert.deepEqual(EVENT_LIMITS, fixture.limits);
  assert.equal(MCP_EVENT_SUMMARY_MAX_CHARS, 200);
});

test("data matching is strict, deterministic and supports defaults, aliases and list-any", () => {
  const filters: McpEventFilterRule[] = [
    { argument: "repo", fields: ["repo"], normalize: ["lowercase"], required: true },
    { argument: "branchPrefix", fields: ["branch"], match: "prefix" },
    { argument: "actions", fields: ["action"], default: ["created"], aliases: { merged: ["closed"] } },
    { argument: "labels", fields: ["labels", "label"], mode: "any", normalize: ["lowercase"] },
  ];
  const fields = { repo: "Acme/API", branch: "release/One", action: "created", labels: ["feature"], label: "Bug" };
  assert.ok(matchesMcpEventFilters({ filters }, { repo: "acme/api", labels: ["BUG"], branchPrefix: "release/" }, fields));
  assert.equal(matchesMcpEventFilters({ filters }, { repo: "acme/api" }, { ...fields, action: "updated" }), false);
  assert.equal(matchesMcpEventFilters({ filters }, { repo: "acme/api", branchPrefix: "Release/" }, fields), false);
  assert.equal(matchesMcpEventFilters({ filters }, { repo: "acme/api", labels: [] }, fields), false);
  assert.equal(matchesMcpEventFilters({ filters }, { repo: "acme/api", unknown: true }, fields), false);
  assert.equal(matchesMcpEventFilters({ filters }, {}, fields), false);
  assert.ok(matchesMcpEventFilters({ filters }, { repo: "acme/api", actions: ["closed"] }, { ...fields, action: "merged" }));
  assert.equal(matchesMcpEventFilters({ filters }, { repo: "acme/api", actions: ["merged"] }, { ...fields, action: "closed" }), false);
  assert.equal(matchesMcpEventFilters({ filters: [{ argument: "id", fields: ["id"], required: true }] }, { id: 1 }, { id: "1" }), false);
  assert.equal(matchesMcpEventFilters({ filters: [{ argument: "toString", fields: ["constructor"], required: true }] }, {}, {}), false);
  assert.ok(matchesMcpEventFilters({ filters, matches: (args, values) => args.id === values.other }, { id: 1 }, { other: 1 }));
});

test("resolved Slack IDs select the native channel field without name fallback", () => {
  const filters: McpEventFilterRule[] = [{ argument: "channel", resolved: "channelId", fields: ["channel"], normalize: ["trim", "strip-hash", "lowercase"], required: true }];
  assert.ok(matchesMcpEventFilters({ filters }, { channel: "#updates", channelId: "C123" }, { channel: "c123", channelName: "renamed" }));
  assert.equal(matchesMcpEventFilters({ filters }, { channel: "#updates" }, { channel: "C123", channelName: "updates" }), false);
});

test("field limits count UTF-8, JSON overhead and flat scalar/list types without truncation", () => {
  assert.equal(exceededMcpEventFieldLimit({ string: "😀".repeat(256), number: 1, bool: false, nil: null, list: ["😀".repeat(64)] }), null);
  assert.match(exceededMcpEventFieldLimit({ value: "😀".repeat(257) })!, /1024/);
  assert.match(exceededMcpEventFieldLimit({ value: ["😀".repeat(65)] })!, /256/);
  assert.equal(exceededMcpEventFieldLimit({ value: Array(128).fill("x") }), null);
  assert.match(exceededMcpEventFieldLimit({ value: Array(129).fill("x") })!, /128 items/);
  assert.match(exceededMcpEventFieldLimit(Object.fromEntries(Array.from({ length: 33 }, (_, index) => [`k${index}`, null])))!, /32 keys/);
  assert.match(exceededMcpEventFieldLimit(Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`k${index}`, "x".repeat(1024)])))!, /8192 bytes/);
  for (const value of [{ nested: true }, [["nested"]], [1], undefined, NaN, Infinity, 1n]) assert.ok(exceededMcpEventFieldLimit({ value }));
});

test("multiple field violations preserve Control's public size-limit priority", () => {
  for (const fields of [
    { list: Array(129).fill("x"), scalar: "x".repeat(1025) },
    { scalar: "x".repeat(1025), list: Array(129).fill("x") },
  ]) assert.equal(exceededMcpEventFieldLimit(fields), "fields: 1024 bytes per string");
  for (const fields of [
    { item: ["x".repeat(257)], list: Array(129).fill("x") },
    { list: Array(129).fill("x"), item: ["x".repeat(257)] },
  ]) assert.equal(exceededMcpEventFieldLimit(fields), "fields: 128 items per list");
});

test("detail limits use serialized JSON bytes and reject non-serializable data", () => {
  assert.equal(exceededMcpEventDetailLimit(undefined), null);
  assert.equal(exceededMcpEventDetailLimit({ text: "x".repeat(65525) }), null);
  assert.match(exceededMcpEventDetailLimit({ text: "x".repeat(65526) })!, /65536 bytes/);
  assert.match(exceededMcpEventDetailLimit({ text: '"'.repeat(40000) })!, /65536 bytes/);
  const circular: Record<string, unknown> = {}; circular.self = circular;
  assert.match(exceededMcpEventDetailLimit(circular)!, /JSON serializable/);
});

test("detail reserves one envelope level and bounds wire depth before admission", () => {
  const nested = (depth: number): unknown => depth ? { child: nested(depth - 1) } : "leaf";
  assert.equal(EVENT_LIMITS.jsonDepth, 64);
  assert.equal(exceededMcpEventDetailLimit(nested(63)), null);
  assert.match(exceededMcpEventDetailLimit(nested(64))!, /64 JSON levels/);
  assert.equal(exceededMcpEventDetailLimit({ text: "[{}]".repeat(100) }), null);
});
