import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import {
  githubIssueMcpEvent as issue,
  githubBranchMcpEvent as branch,
  githubPullRequestMcpEvent as pull,
} from "./mcp-events.js";
const repository = {
  full_name: "AgentWorkforce/cloud",
  html_url: "https://github.com/AgentWorkforce/cloud",
  pushed_at: 1700000000,
};
const plain = {
  number: 42,
  title: "Ship it",
  body: "details",
  labels: [{ name: "bug" }],
  updated_at: "2026-12-01T00:00:00Z",
};
const issueInput = {
  workspaceId: "w",
  eventType: "issues.opened",
  payload: {
    repository,
    issue: plain,
    action: "opened",
    sender: { login: "k" },
  },
};
const branchInput = {
  workspaceId: "w",
  eventType: "push",
  payload: {
    repository,
    ref: "refs/heads/release/One",
    created: true,
    after: "abc123",
    sender: { login: "k" },
    head_commit: { message: "commit detail" },
  },
};
test("github.issue golden payload, schemas, any-label filter and plain-issue comments", async () => {
  const args = issue.parseArguments({
    repo: "AgentWorkforce/Cloud",
    issueNumber: "42",
    labels: ["BUG"],
  });
  assert.deepEqual(args, {
    repo: "agentworkforce/cloud",
    issueNumber: 42,
    labels: ["bug"],
  });
  const event = await issue.normalize(issueInput);
  assert.ok(event);
  assert.deepEqual(event.data, {
    repo: "AgentWorkforce/cloud",
    issueNumber: 42,
    event: "issues",
    action: "opened",
    actor: "k",
    title: "Ship it",
    url: null,
    labels: ["bug"],
    label: null,
    summary: 'k opened issue AgentWorkforce/cloud#42 "Ship it"',
  });
  const ajv = new Ajv2020({ strict: false });
  assert.ok(ajv.compile(issue.definition.inputSchema)(args));
  assert.ok(
    ajv.compile(issue.definition.payloadSchema)(issue.payload(event, "inbox")),
  );
  assert.ok(issue.matches(args, event.data));
  assert.equal(
    issue.matches({ ...args, labels: ["other"] }, event.data),
    false,
  );
  assert.equal(issue.detail(event).text, "details");
  assert.equal(
    (await issue.normalize({ ...issueInput, deliveryId: "delivery" }))
      ?.sourceId,
    "github:delivery",
  );
  const removed = await issue.normalize({
    ...issueInput,
    eventType: "issues.unlabeled",
    payload: {
      ...issueInput.payload,
      action: "unlabeled",
      issue: { ...plain, labels: [] },
      label: { name: "bug" },
    },
  });
  assert.ok(removed);
  assert.ok(issue.matches(args, removed.data));
  const commentInput = {
    ...issueInput,
    eventType: "issue_comment.created",
    payload: {
      ...issueInput.payload,
      action: "created",
      comment: { id: 1, body: "a comment" },
    },
  };
  assert.ok(await issue.normalize(commentInput));
  assert.equal(await pull.normalize(commentInput), null);
  const prComment = {
    ...commentInput,
    payload: { ...commentInput.payload, issue: { ...plain, pull_request: {} } },
  };
  assert.equal(await issue.normalize(prComment), null);
  assert.ok(await pull.normalize(prComment));
  for (const invalid of [
    { repo: "a/b", labels: [] },
    { repo: "a/b", labels: [""] },
    { repo: "a/b", extra: true },
  ])
    assert.throws(() => issue.parseArguments(invalid));
});
test("github.branch push-only creation/deletion and exact/prefix filters", async () => {
  const args = branch.parseArguments({
    repo: "AgentWorkforce/cloud",
    branchPrefix: "release/",
    actions: ["created"],
  });
  assert.deepEqual(args, {
    repo: "agentworkforce/cloud",
    branchPrefix: "release/",
  });
  const event = await branch.normalize(branchInput);
  assert.ok(event);
  assert.deepEqual(event.data, {
    repo: "AgentWorkforce/cloud",
    branch: "release/One",
    action: "created",
    actor: "k",
    headSha: "abc123",
    previousSha: null,
    url: "https://github.com/AgentWorkforce/cloud/tree/release/One",
    summary: "k created branch release/One in AgentWorkforce/cloud",
  });
  const ajv = new Ajv2020({ strict: false });
  assert.ok(ajv.compile(branch.definition.inputSchema)(args));
  assert.ok(
    ajv.compile(branch.definition.payloadSchema)(
      branch.payload(event, "inbox"),
    ),
  );
  assert.ok(branch.matches(args, event.data));
  assert.equal(
    branch.matches({ ...args, branch: "release/one" }, event.data),
    false,
  );
  assert.equal(event.occurredAt?.toISOString(), "2023-11-14T22:13:20.000Z");
  const deleted = await branch.normalize({
    ...branchInput,
    payload: {
      ...branchInput.payload,
      created: false,
      deleted: true,
      after: "000000",
    },
  });
  assert.ok(deleted);
  assert.equal(deleted.data.headSha, null);
  assert.equal(branch.matches(args, deleted.data), false);
  assert.ok(
    branch.matches(
      branch.parseArguments({
        repo: "AgentWorkforce/cloud",
        actions: ["deleted"],
      }),
      deleted.data,
    ),
  );
  assert.equal(
    await branch.normalize({ ...branchInput, eventType: "create" }),
    null,
  );
  const updated = await branch.normalize({
    ...branchInput,
    payload: { ...branchInput.payload, created: false, before: "old-sha" },
  });
  assert.ok(updated);
  assert.equal(updated.data.action, "updated");
  assert.equal(updated.data.previousSha, "old-sha");
  assert.equal(branch.matches(args, updated.data), false);
  const updateArgs = branch.parseArguments({
    repo: "AgentWorkforce/cloud",
    actions: ["updated"],
    branchPrefix: "release/*",
  });
  assert.equal(updateArgs.branchPrefix, "release/");
  assert.ok(branch.matches(updateArgs, updated.data));
  assert.throws(() =>
    branch.parseArguments({ repo: "a/b", branch: "release/*" }),
  );
  assert.equal(
    await branch.normalize({
      ...branchInput,
      payload: { ...branchInput.payload, ref: "refs/tags/v1" },
    }),
    null,
  );
  assert.throws(() =>
    branch.parseArguments({ repo: "a/b", branch: "one", branchPrefix: "o" }),
  );
  assert.throws(() =>
    branch.parseArguments({ repo: "a/b", actions: ["pushed"] }),
  );
  assert.equal(
    (await branch.normalize({ ...branchInput, deliveryId: "delivery" }))
      ?.sourceId,
    "github:delivery",
  );
  assert.equal((await branch.normalize(branchInput))?.sourceId, event.sourceId);
});
