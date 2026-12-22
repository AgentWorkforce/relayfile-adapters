import assert from "node:assert/strict";
import test from "node:test";
import { MCP_EVENT_REGISTRY, EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS, matchesMcpEventFilters } from "./index.js";
import { EVENT_LIMITS as CORE_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS as CORE_SUMMARY } from "@relayfile/adapter-core/mcp-events";
const page = "0123456789abcdef0123456789abcdef", database = "1123456789abcdef0123456789abcdef";
const fixtures: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
  ["github.pull_request", { repo: "Acme/API", pullNumber: 42, actions: ["closed"] }, { repo: "Acme/API", pullNumber: 42, event: "pull_request", action: "merged" }],
  ["github.pull_request", { repo: "Acme/API", events: ["pull_request_review"] }, { repo: "Acme/API", pullNumber: 42, event: "issue_comment", action: "created" }],
  ["github.issue", { repo: "Acme/API", labels: ["BUG"] }, { repo: "Acme/API", issueNumber: 42, event: "issues", action: "unlabeled", labels: ["feature"], label: "bug" }],
  ["github.issue", { repo: "Acme/API", issueNumber: 43 }, { repo: "Acme/API", issueNumber: 42, event: "issues", action: "opened" }],
  ["github.branch", { repo: "Acme/API" }, { repo: "Acme/API", branch: "main", action: "updated" }],
  ["github.branch", { repo: "Acme/API", branchPrefix: "release/*", actions: ["updated"] }, { repo: "Acme/API", branch: "release/One", action: "updated" }],
  ["github.branch", { repo: "Acme/API", branch: "Main" }, { repo: "Acme/API", branch: "main", action: "created" }],
  ["slack.message.created", { channel: "C123", mention: false }, { channel: "c123", mention: true }],
  ["slack.message.created", { channel: "C123", mention: true, connectionId: "c" }, { channel: "C123", mention: false, connectionId: "c" }],
  ["slack.message.created", { channel: "#updates" }, { channel: "C123", channelName: "updates", mention: false }],
  ["notion.page.updated", { page }, { pageId: page, databaseId: database, connectionId: "c" }],
  ["notion.page.updated", { page, database }, { pageId: page, databaseId: null, connectionId: "c" }],
  ["notion.page.updated", { database, connectionId: "c" }, { pageId: page, databaseId: database, connectionId: "other" }],
];

test("declarative rules and provider reference matchers agree on canonical fixtures", () => {
  for (const [name, raw, fields] of fixtures) {
    const entry = MCP_EVENT_REGISTRY.get(name)!;
    const args = entry.parseFilters(raw);
    assert.equal(matchesMcpEventFilters({ filters: entry.filters }, args, fields), entry.declaration.matches(args, fields), name);
    assert.equal(entry.matches(args, fields), entry.declaration.matches(args, fields), name);
  }
  assert.throws(() => MCP_EVENT_REGISTRY.get("notion.page.updated")!.parseFilters({ connectionId: "c" }));
});

test("resolved Slack rules agree through the typed aggregate hook", async () => {
  const entry = MCP_EVENT_REGISTRY.get("slack.message.created")!;
  const declaration = entry.declaration;
  assert.ok("resolveArguments" in declaration);
  const args = await declaration.resolveArguments({ channel: "#updates" }, async () => ({ id: "C123" }));
  const fields = { channel: "C123", mention: false };
  assert.ok(entry.matches(args, fields));
  assert.equal(entry.matches(args, fields), declaration.matches(args, fields));
  assert.deepEqual(entry.upgradable, ["mention"]);
});

test("core and aggregate expose the same exact envelope limits", () => {
  assert.deepEqual(EVENT_LIMITS, CORE_LIMITS);
  assert.equal(MCP_EVENT_SUMMARY_MAX_CHARS, CORE_SUMMARY);
  assert.equal(CORE_SUMMARY, 200);
});
