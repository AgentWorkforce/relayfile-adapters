import assert from "node:assert/strict";
import test from "node:test";
import type { McpEventDeclaration, McpEventInput } from "@relayfile/adapter-core/mcp-events";
import {
  githubIssueMcpEvent,
  githubPullRequestMcpEvent,
  githubBranchMcpEvent,
} from "./mcp-events.js";

const old = "2020-01-01T00:00:00Z";
const arrival = "2026-12-22T18:00:00Z";
const laterArrival = "2026-12-22T19:00:00Z";
const repository = { full_name: "acme/api" };
const parent = { number: 7, title: "Fixture", updated_at: old, created_at: "2019-01-01T00:00:00Z" };
const comment = { id: 10, body: "Comment", updated_at: old, created_at: "2019-01-01T00:00:00Z" };

// Source IDs captured from the actual published 0.3.1 registry, without a delivery ID.
const fixtures: {
  route: string;
  declaration: McpEventDeclaration;
  input: McpEventInput;
  sourceId: string;
  detailEntity: "issue" | "comment";
}[] = [
  {
    route: "deleted issue",
    declaration: githubIssueMcpEvent,
    input: { workspaceId: "example", eventType: "issues.deleted", payload: { repository, action: "deleted", issue: parent } },
    sourceId: "github:7046268e1296a2edf47a154ba823709c1a89aeab",
    detailEntity: "issue",
  },
  {
    route: "deleted issue comment",
    declaration: githubIssueMcpEvent,
    input: { workspaceId: "example", eventType: "issue_comment.deleted", payload: { repository, action: "deleted", issue: parent, comment } },
    sourceId: "github:2eb0596cd0497c39007d505d76d71dd6554c03b2",
    detailEntity: "comment",
  },
  {
    route: "deleted PR conversation comment",
    declaration: githubPullRequestMcpEvent,
    input: { workspaceId: "example", eventType: "issue_comment.deleted", payload: { repository, action: "deleted", issue: { ...parent, pull_request: {} }, comment } },
    sourceId: "github:b4c3d352b91720ab99982a9992e44bfdb17f112b",
    detailEntity: "comment",
  },
  {
    route: "deleted PR review comment",
    declaration: githubPullRequestMcpEvent,
    input: { workspaceId: "example", eventType: "pull_request_review_comment.deleted", payload: { repository, action: "deleted", pull_request: parent, comment } },
    sourceId: "github:ab4f0180beb5e4e24fef6aad79f66fb6bbcde522",
    detailEntity: "comment",
  },
];

for (const fixture of fixtures) {
  test(`${fixture.route}: deletion after an old edit sorts into a recent window`, async () => {
    const payloadBefore = structuredClone(fixture.input.payload);
    const deletion = await fixture.declaration.normalize({ ...fixture.input, timestamp: arrival });
    assert.ok(deletion);
    assert.equal(deletion.occurredAt?.toISOString(), new Date(arrival).toISOString());
    const historicalEdit = await fixture.declaration.normalize({
      ...fixture.input,
      timestamp: arrival,
      eventType: `${fixture.input.eventType.split(".")[0]}.edited`,
      payload: { ...fixture.input.payload, action: "edited" },
    });
    assert.ok(historicalEdit);
    assert.equal(historicalEdit.occurredAt?.toISOString(), new Date(old).toISOString());
    const ordered = [historicalEdit, deletion].sort((a, b) => b.occurredAt!.getTime() - a.occurredAt!.getTime());
    assert.equal(ordered[0], deletion);
    const since = new Date("2026-12-22T17:00:00Z");
    assert.deepEqual(ordered.filter(event => event.occurredAt! >= since).map(event => event.sourceId), [fixture.sourceId]);
    assert.equal((deletion.detail[fixture.detailEntity] as Record<string, unknown>).updatedAt, old);
    assert.deepEqual(fixture.input.payload, payloadBefore);
  });

  test(`${fixture.route}: published source IDs and provider data ignore arrival changes`, async () => {
    const baseline = await fixture.declaration.normalize(fixture.input);
    assert.ok(baseline);
    assert.equal(baseline.sourceId, fixture.sourceId);
    for (const timestamp of [undefined, null, "invalid", arrival, laterArrival]) {
      const occurrence = await fixture.declaration.normalize({ ...fixture.input, timestamp });
      assert.ok(occurrence);
      assert.equal(occurrence.sourceId, fixture.sourceId);
      assert.deepEqual(occurrence.data, baseline.data);
      assert.deepEqual(occurrence.match, baseline.match);
      assert.deepEqual(occurrence.detail, baseline.detail);
      const delivered = await fixture.declaration.normalize({ ...fixture.input, timestamp, deliveryId: "delivery" });
      assert.equal(delivered?.sourceId, "github:delivery");
    }
  });

  test(`${fixture.route}: missing or invalid arrival never falls back to a record date`, async () => {
    for (const timestamp of [undefined, null, "invalid", "", " "]) {
      const occurrence = await fixture.declaration.normalize({ ...fixture.input, timestamp });
      assert.ok(occurrence);
      assert.equal(occurrence.occurredAt, null);
      assert.equal(occurrence.sourceId, fixture.sourceId);
      assert.equal((occurrence.detail[fixture.detailEntity] as Record<string, unknown>).updatedAt, old);
    }
  });

  test(`${fixture.route}: non-delete record timestamp precedence is unchanged`, async () => {
    const kind = fixture.input.eventType.split(".")[0];
    for (const action of [kind === "issues" ? "opened" : "created", "edited"]) {
      const occurrence = await fixture.declaration.normalize({
        ...fixture.input,
        timestamp: arrival,
        eventType: `${kind}.${action}`,
        payload: { ...fixture.input.payload, action },
      });
      assert.ok(occurrence);
      assert.equal(occurrence.occurredAt?.toISOString(), new Date(old).toISOString());
    }
  });
}

test("review timestamp precedence remains unchanged", async () => {
  for (const action of ["submitted", "edited", "dismissed"]) {
    const occurrence = await githubPullRequestMcpEvent.normalize({
      workspaceId: "example",
      timestamp: arrival,
      eventType: `pull_request_review.${action}`,
      payload: { repository, action, pull_request: parent, review: { id: 10, updated_at: old, submitted_at: old } },
    });
    assert.ok(occurrence);
    assert.equal(occurrence.occurredAt?.toISOString(), new Date(action === "submitted" ? old : arrival).toISOString());
  }
});

test("deleted branches already leave occurrence time to the receiving host", async () => {
  const occurrence = await githubBranchMcpEvent.normalize({
    workspaceId: "example",
    timestamp: arrival,
    eventType: "push",
    payload: {
      repository,
      ref: "refs/heads/topic",
      deleted: true,
      before: "old-head",
      after: "0000000000000000000000000000000000000000",
      head_commit: { id: "old-head", timestamp: old },
    },
  });
  assert.ok(occurrence);
  assert.equal(occurrence.data.action, "deleted");
  assert.equal(occurrence.occurredAt, null);
  assert.equal(occurrence.sourceId, "github:0e4c98ccc1d79c93ac17103c9c143913e5600a72");
});
