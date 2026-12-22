import assert from "node:assert/strict";
import test from "node:test";
import { MCP_EVENT_CATALOG, MCP_EVENT_CATALOG_VERSION } from "@relayfile/adapter-core/mcp-events";
import { MCP_EVENT_REGISTRY, EVENT_LIMITS, MCP_EVENT_SUMMARY_MAX_CHARS } from "./index.js";

test("one registry import contains every generated declaration and discovery version", () => {
  assert.equal(MCP_EVENT_REGISTRY.catalogVersion, MCP_EVENT_CATALOG_VERSION);
  assert.deepEqual(MCP_EVENT_REGISTRY.envelope(), { catalogVersion: MCP_EVENT_CATALOG_VERSION, events: MCP_EVENT_CATALOG.map(({ definition, ...metadata }) => ({ ...definition, ...metadata })), limits: EVENT_LIMITS, summaryMaxChars: MCP_EVENT_SUMMARY_MAX_CHARS });
  assert.deepEqual(MCP_EVENT_REGISTRY.list().map(entry => entry.name), MCP_EVENT_CATALOG.map(entry => entry.definition.name));
  for (const metadata of MCP_EVENT_CATALOG) {
    const entry = MCP_EVENT_REGISTRY.get(metadata.definition.name);
    assert.ok(entry);
    for (const key of ["name", "description", "inputSchema", "payloadSchema", "delivery"] as const)
      assert.deepEqual(entry[key], metadata.definition[key]);
    assert.equal(entry.nextSteps, metadata.nextSteps);
    assert.deepEqual(entry.sourceWebhookTypes, metadata.sourceWebhookTypes);
    assert.equal(entry.parseFilters, entry.declaration.parseArguments);
    assert.deepEqual(entry.filters, metadata.filters);
    assert.deepEqual(entry.upgradable, "upgradable" in metadata ? metadata.upgradable : undefined);
    assert.equal(typeof entry.declaration.normalize, "function");
    assert.equal(typeof entry.declaration.detail, "function");
  }
  assert.equal(MCP_EVENT_REGISTRY.get("unknown.event"), undefined);
  assert.equal(MCP_EVENT_REGISTRY.get("__proto__"), undefined);
  assert.ok(Object.isFrozen(MCP_EVENT_REGISTRY.list()));
});

test("registry aliases retain subscription canonicalization and matching", () => {
  assert.deepEqual(MCP_EVENT_REGISTRY.get("github.pull_request")!.parseFilters({ repo: "https://github.com/AgentWorkforce/cloud/", pullNumber: "42", actions: ["Opened"] }),
    { repo: "agentworkforce/cloud", pullNumber: 42, actions: ["opened"] });
  const slack = MCP_EVENT_REGISTRY.get("slack.message.created")!;
  const args = slack.parseFilters({ channel: "#Updates", mention: false });
  assert.deepEqual(args, { channel: "updates" });
  assert.equal(slack.matches(args, { channel: "C123", channelName: "updates", mention: false }), false);
  assert.ok(slack.matches(slack.parseFilters({ channel: "C123" }), { channel: "C123", mention: false }));
  const branch = MCP_EVENT_REGISTRY.get("github.branch")!;
  assert.ok(branch.matches(branch.parseFilters({ repo: "acme/api" }), { repo: "acme/api", branch: "main", action: "created" }));
  assert.equal(branch.matches(branch.parseFilters({ repo: "acme/api" }), { repo: "acme/api", branch: "main", action: "updated" }), false);
});


test("aggregate retains the typed Slack resolver without provider imports", async () => {
  const entry = MCP_EVENT_REGISTRY.get("slack.message.created")!;
  const declaration = entry.declaration;
  assert.ok("resolveArguments" in declaration);
  const filters = await declaration.resolveArguments({ channel: "#updates", connectionId: "c" }, async query => {
    assert.deepEqual(query, { channel: "updates", connectionId: "c" });
    return { id: "C123" };
  });
  assert.ok(entry.matches(filters, { channel: "C123", channelName: null, connectionId: "c" }));
});


test("aggregate retains typed Linear parent-context normalization", async () => {
  const entry = MCP_EVENT_REGISTRY.get("linear.comment")!;
  const declaration = entry.declaration;
  assert.ok("normalizeWithIssue" in declaration);
  const occurrence = await declaration.normalizeWithIssue({
    workspaceId: "w", connectionId: "c", eventType: "comment.update",
    payload: { data: { id: "comment-1", issue: { id: "issue-1", identifier: "ENG-1" }, body: "Review me" } },
  }, async query => {
    assert.deepEqual(query, { workspaceId: "w", connectionId: "c", issueId: "issue-1" });
    return { id: "issue-1", projectId: "p" };
  });
  assert.ok(occurrence);
  assert.ok(entry.matches(entry.parseFilters({ project: "p" }), occurrence.data));
});
