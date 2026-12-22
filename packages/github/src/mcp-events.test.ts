import { exceededMcpEventDetailLimit } from "@relayfile/adapter-core/mcp-events";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { Ajv2020 as Ajv } from "ajv/dist/2020.js";
import {
  githubPullRequestMcpEvent as event,
  githubPullRequestEventFrom,
  parseGitHubPullRequestArguments,
  matchesGitHubPullRequestFilter,
} from "./mcp-events.js";
const repository = { full_name: "AgentWorkforce/cloud" };
const pull = {
  number: 42,
  title: "Ship it",
  body: "full body",
  html_url: "https://github.com/AgentWorkforce/cloud/pull/42",
  updated_at: "2026-10-22T10:00:00Z",
};
const input = {
  workspaceId: "w",
  eventType: "pull_request.opened",
  payload: {
    repository,
    pull_request: pull,
    action: "opened",
    sender: { login: "k" },
  },
};
test("PR golden payload and schemas match existing cloud contract", async () => {
  const ajv = new Ajv({ strict: false });
  const args = event.parseArguments({
    repo: "https://github.com/AgentWorkforce/Cloud/",
    pullNumber: "42",
    actions: ["Opened"],
  });
  assert.deepEqual(args, {
    repo: "agentworkforce/cloud",
    pullNumber: 42,
    actions: ["opened"],
  });
  assert.ok(ajv.compile(event.definition.inputSchema)(args));
  const occurrence = await event.normalize(input);
  assert.ok(occurrence);
  const payload = event.payload(occurrence, "inbox");
  assert.deepEqual(payload, {
    repo: "AgentWorkforce/cloud",
    pullNumber: 42,
    event: "pull_request",
    action: "opened",
    actor: "k",
    title: "Ship it",
    url: pull.html_url,
    summary: 'k opened pull request AgentWorkforce/cloud#42 "Ship it"',
    agent: "inbox",
  });
  assert.ok(ajv.compile(event.definition.payloadSchema)(payload));
  assert.equal(event.detail(occurrence).text, "full body");
  assert.equal(
    occurrence.occurredAt?.toISOString(),
    "2026-10-22T10:00:00.000Z",
  );
  assert.ok(event.matches(args, occurrence.data));
  assert.equal(
    event.matches({ repo: "elsewhere/repo" }, occurrence.data),
    false,
  );
});
test("PR retries, reordered keys, deliveries and label changes preserve cloud identity", async () => {
  const first = await event.normalize(input);
  assert.ok(first);
  const canonical =
    '{"action":"opened","pull_request":{"body":"full body","html_url":"https://github.com/AgentWorkforce/cloud/pull/42","number":42,"title":"Ship it","updated_at":"2026-10-22T10:00:00Z"},"repository":{"full_name":"AgentWorkforce/cloud"},"sender":{"login":"k"}}';
  const expected = createHash("sha256")
    .update(`["pull_request.opened",${canonical}]`)
    .digest("hex")
    .slice(0, 40);
  assert.equal(first.sourceId, `github:${expected}`);
  const reordered = await event.normalize({
    ...input,
    payload: {
      sender: input.payload.sender,
      action: "opened",
      pull_request: pull,
      repository,
    },
  });
  assert.equal(reordered?.sourceId, first.sourceId);
  assert.equal(
    (await event.normalize({ ...input, deliveryId: "d-1" }))?.sourceId,
    "github:d-1",
  );
  const labeled = async (name: string) =>
    event.normalize({
      ...input,
      eventType: "pull_request.labeled",
      payload: { ...input.payload, label: { name } },
    });
  assert.notEqual(
    (await labeled("bug"))?.sourceId,
    (await labeled("urgent"))?.sourceId,
  );
});
test("PR merge filters, review/comment details, truncation and unrelated activity", async () => {
  assert.equal(
    matchesGitHubPullRequestFilter(
      { repo: "a/b", actions: ["closed"] },
      { repo: "A/B", action: "merged" },
    ),
    true,
  );
  assert.equal(
    matchesGitHubPullRequestFilter(
      { repo: "a/b", events: ["issue_comment"] },
      { repo: "a/b", event: "pull_request" },
    ),
    false,
  );
  for (const args of [
    { repo: "" },
    { repo: "a/b", extra: true },
    { repo: "a/b", pullNumber: -1 },
    { repo: "a/b", events: [] },
    { repo: "a/b", actions: ["has space"] },
  ])
    assert.throws(() => parseGitHubPullRequestArguments(args));
  for (const kind of ["push", "issues.opened", "issue_comment.created"])
    assert.equal(
      await githubPullRequestEventFrom({
        ...input,
        eventType: kind,
        payload: { repository, issue: { number: 1 } },
      }),
      null,
    );
  const merged = await event.normalize({
    ...input,
    payload: {
      ...input.payload,
      action: "closed",
      pull_request: { ...pull, merged: true },
    },
  });
  assert.equal(merged?.data.action, "merged");
  for (const kind of [
    "pull_request_review",
    "pull_request_review_comment",
    "issue_comment",
  ]) {
    const result = await event.normalize({
      ...input,
      eventType: `${kind}.created`,
      payload: {
        ...input.payload,
        issue: { ...pull, pull_request: {} },
        review: { id: 1, body: "review", state: "approved" },
        comment: { id: 2, body: "x".repeat(20000) },
      },
    });
    assert.ok(result);
    assert.ok(event.summarize(result).length <= 200);
    assert.equal(exceededMcpEventDetailLimit(result.detail), null);
  }
});

test("PR summaries and full-detail bodies preserve emoji at truncation boundaries", async () => {
  const occurrence = await event.normalize({
    ...input,
    payload: {
      ...input.payload,
      pull_request: {
        ...pull,
        title: "x".repeat(180) + "😀tail".repeat(5),
        body: "x".repeat(15998) + "😀tail",
      },
    },
  });
  assert.ok(occurrence);
  for (const value of [
    event.summarize(occurrence),
    String(occurrence.detail.text),
  ])
    assert.equal(
      new TextDecoder().decode(new TextEncoder().encode(value)),
      value,
    );
});

test("Edited/dismissed reviews never masquerade as their original submission", async () => {
  for (const action of ["edited", "dismissed"]) {
    const update = {
      ...input,
      eventType: `pull_request_review.${action}`,
      payload: {
        ...input.payload,
        action,
        review: { body: "updated", submitted_at: "2020-01-01T00:00:00Z" },
      },
    };
    assert.equal((await event.normalize(update))?.occurredAt, null);
    assert.equal(
      (
        await event.normalize({ ...update, timestamp: "2026-12-01T00:00:00Z" })
      )?.occurredAt?.toISOString(),
      "2026-12-01T00:00:00.000Z",
    );
  }
});
