import type { ConnectionProvider, ProxyResponse } from "@relayfile/sdk";
import { createHmac } from 'node:crypto';
import { jiraIssueMcpEvent } from '../mcp-events.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAtlassianQueryStringHash,
  normalizeJiraWebhook,
  verifyAtlassianConnectJwt,
} from '../webhook-normalizer.js';

const SHARED_SECRET = 'top-secret';
const NOW = 1_700_000_000;
const METHOD = 'POST';
const PATH = '/webhooks/jira';
const QUERY = { issue: 'ENG-42' };

function signJwt(claimOverrides: Record<string, unknown> = {}): string {
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: 'jira-client-key',
    iat: NOW,
    exp: NOW + 300,
    qsh: computeAtlassianQueryStringHash({ method: METHOD, path: PATH, query: QUERY }),
    ...claimOverrides,
  };
  const encodedHeader = base64UrlJson(header);
  const encodedPayload = base64UrlJson(payload);
  const signature = createHmac('sha256', SHARED_SECRET)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64url');
  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

describe('normalizeJiraWebhook', () => {
  it('accepts a known-good Atlassian Connect HS256 JWT', () => {
    const token = signJwt();
    const normalized = normalizeJiraWebhook(
      {
        webhookEvent: 'jira:issue_updated',
        issue: {
          id: '10001',
          key: 'ENG-42',
          fields: { summary: 'Fix login redirect' },
        },
      },
      {
        config: { sharedSecret: SHARED_SECRET },
        headers: {
          authorization: `JWT ${token}`,
          'x-relay-connection-id': 'conn-1',
        },
        method: METHOD,
        nowSeconds: NOW,
        path: PATH,
        query: QUERY,
      },
    );

    assert.equal(normalized.provider, 'jira');
    assert.equal(normalized.connectionId, 'conn-1');
    assert.equal(normalized.eventType, 'issue.updated');
    assert.equal(normalized.objectType, 'issue');
    assert.equal(normalized.objectId, '10001');
  });

  it('classifies terminal issue status transitions as completed events', () => {
    const normalized = normalizeJiraWebhook(
      {
        webhookEvent: 'jira:issue_updated',
        issue: {
          id: '10001',
          key: 'ENG-42',
          fields: {
            status: { name: 'Done', statusCategory: { key: 'done' } },
            summary: 'Ship the digest',
          },
        },
        changelog: {
          histories: [
            {
              items: [
                { field: 'status', fromString: 'In Progress', toString: 'Done' },
              ],
            },
          ],
        },
      },
      {
        config: { sharedSecret: SHARED_SECRET },
        headers: {
          authorization: `JWT ${signJwt()}`,
          'x-relay-connection-id': 'conn-1',
        },
        method: METHOD,
        nowSeconds: NOW,
        path: PATH,
        query: QUERY,
      },
    );

    assert.equal(normalized.eventType, 'issue.completed');
    assert.equal(normalized.objectType, 'issue');
    assert.equal(normalized.objectId, '10001');
  });

  it('MCP distinguishes edits after completion from a real completion transition', async () => {
    for (const [changelog, expected] of [
      [{ items: [{ field: 'summary' }] }, 'updated'],
      [{ items: [{ fieldId: 'description' }] }, 'updated'],
      [{ histories: [{ items: [{ field: 'summary' }] }] }, 'updated'],
      [{ items: [{ field: 'status', fromString: 'In Progress', toString: 'Done' }] }, 'completed'],
      [{ items: [{ fieldId: 'resolution', toString: 'Fixed' }] }, 'completed'],
      [undefined, 'completed'],
      [{ items: [] }, 'completed'],
    ] as const) {
      const normalized = normalizeJiraWebhook({
        webhookEvent: 'jira:issue_updated',
        issue: { id: '10001', key: 'ENG-42', fields: {
          summary: 'Ship', status: { name: 'Done', statusCategory: { key: 'done' } },
        } },
        ...(changelog ? { changelog } : {}),
      }, {
        config: { sharedSecret: SHARED_SECRET },
        headers: { authorization: `JWT ${signJwt()}` },
        method: METHOD, nowSeconds: NOW, path: PATH, query: QUERY,
      });
      assert.equal(normalized.eventType, 'issue.completed', 'legacy VFS behavior stays compatible');
      const occurrence = await jiraIssueMcpEvent.normalize({ workspaceId: 'w', ...normalized });
      assert.ok(occurrence);
      assert.equal(occurrence.data.action, expected);
      assert.equal(occurrence.data.summary, `ENG-42 issue ${expected}: Ship`);
      assert.equal(jiraIssueMcpEvent.matches({ issue: 'ENG-42', actions: ['updated'] }, occurrence.data), expected === 'updated');
      assert.equal(jiraIssueMcpEvent.matches({ issue: 'ENG-42', actions: ['completed'] }, occurrence.data), expected === 'completed');
    }
  });

  it('classifies canceled issue status transitions as completed events', () => {
    const normalized = normalizeJiraWebhook(
      {
        webhookEvent: 'jira:issue_updated',
        issue: {
          id: '10002',
          key: 'ENG-43',
          fields: {
            status: { name: 'Canceled', statusCategory: { key: 'done' } },
            summary: 'Cancel the obsolete rollout',
          },
        },
        changelog: {
          histories: [
            {
              items: [
                { field: 'status', fromString: 'In Progress', toString: 'Cancelled' },
              ],
            },
          ],
        },
      },
      {
        config: { sharedSecret: SHARED_SECRET },
        headers: {
          authorization: `JWT ${signJwt()}`,
          'x-relay-connection-id': 'conn-1',
        },
        method: METHOD,
        nowSeconds: NOW,
        path: PATH,
        query: QUERY,
      },
    );

    assert.equal(normalized.eventType, 'issue.completed');
    assert.equal(normalized.objectType, 'issue');
    assert.equal(normalized.objectId, '10002');
  });

  it('rejects a tampered-body signature', () => {
    const token = signJwt();
    const tampered = `${token.slice(0, -1)}x`;

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${tampered}`,
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'invalid-signature');
  });

  it('rejects a missing authorization header', () => {
    const result = verifyAtlassianConnectJwt({
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'missing-authorization');
  });

  it('rejects an expired token beyond the allowed clock skew', () => {
    // Default skew is 180s; -200 is past the window.
    const token = signJwt({ exp: NOW - 200 });

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'expired');
  });

  it('honors a configurable clockSkewSeconds for exp validation', () => {
    // exp slightly in the past, but within a generous configured skew.
    const token = signJwt({ exp: NOW - 240 });

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      clockSkewSeconds: 600,
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, true);
  });

  it('rejects a token with a missing iss claim', () => {
    const token = signJwt({ iss: undefined });

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'missing-iss');
  });

  it('rejects a token whose iss does not match the configured clientKey', () => {
    const token = signJwt({ iss: 'rogue-issuer' });

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      clientKey: 'jira-client-key',
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'invalid-iss');
  });

  it('rejects a token with iat in the future beyond the clock skew', () => {
    const token = signJwt({ iat: NOW + 600 });

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      method: METHOD,
      nowSeconds: NOW,
      path: PATH,
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'issued-in-future');
  });

  it('rejects a qsh mismatch', () => {
    const token = signJwt();

    const result = verifyAtlassianConnectJwt({
      authorization: `JWT ${token}`,
      method: METHOD,
      nowSeconds: NOW,
      path: '/different/path',
      query: QUERY,
      sharedSecret: SHARED_SECRET,
    });

    assert.equal(result.ok, false);
    assert.equal(result.reason, 'invalid-qsh');
  });
});


it('MCP comments on terminal parent issues retain the native comment action', async () => {
  const { jiraCommentMcpEvent } = await import('../mcp-events.js');
  for (const action of ['created', 'updated', 'deleted']) {
    const normalized = normalizeJiraWebhook({
      webhookEvent: `comment_${action}`,
      timestamp: 1796083200000,
      changelog: { items: [{ field: "body" }] },
      comment: { id: '9001', body: 'Looks good.' },
      issue: { id: '10001', key: 'ENG-42', fields: { status: { name: 'Done', statusCategory: { key: 'done' } } } },
    }, {
      config: { sharedSecret: SHARED_SECRET }, headers: { authorization: `JWT ${signJwt()}` },
      method: METHOD, nowSeconds: NOW, path: PATH, query: QUERY,
    });
    const occurrence = await jiraCommentMcpEvent.normalize({ ...normalized, workspaceId: 'w' });
    assert.ok(occurrence);
    assert.equal(occurrence.data.action, action);
    assert.deepEqual(occurrence.detail.changes, { items: [{ field: "body" }] });
    assert.equal(occurrence.occurredAt?.toISOString(), "2026-12-01T00:00:00.000Z");
  }
});


it('MCP issue activity recovers native deletion while keeping terminal updates', async () => {
  const { jiraIssueMcpEvent } = await import('../mcp-events.js');
  for (const [native, expected] of [['deleted', 'deleted'], ['created', 'created'], ['updated', 'completed']]) {
    const normalized = normalizeJiraWebhook({
      webhookEvent: `jira:issue_${native}`, timestamp: 1796083200000,
      issue: { id: '10001', key: 'ENG-42', fields: {
        updated: '2026-11-01T00:00:00Z', status: { name: 'Done', statusCategory: { key: 'done' } },
      } },
    }, {
      config: { sharedSecret: SHARED_SECRET }, headers: { authorization: `JWT ${signJwt()}` },
      method: METHOD, nowSeconds: NOW, path: PATH, query: QUERY,
    });
    const occurrence = await jiraIssueMcpEvent.normalize({ ...normalized, workspaceId: 'w' });
    assert.ok(occurrence);
    assert.equal(occurrence.data.action, expected);
    assert.ok(jiraIssueMcpEvent.matches({ issue: 'ENG-42', actions: [expected] }, occurrence.data));
    if (native === 'deleted') assert.equal(occurrence.occurredAt?.toISOString(), '2026-12-01T00:00:00.000Z');
  }
});

it('MCP parent context preserves existing VFS comment paths and retry identity', async () => {
  const { JiraAdapter } = await import('../jira-adapter.js');
  const { jiraCommentMcpEvent } = await import('../mcp-events.js');
  const writes: string[] = [], deletes: string[] = [];
  const provider: ConnectionProvider = {
    name: 'jira', async proxy<T = unknown>(): Promise<ProxyResponse<T>> { return { status: 200, headers: {}, data: {} as T }; },
    async healthCheck() { return true; },
  };
  const adapter = new JiraAdapter({
    async writeFile(input) { writes.push(input.path); return { created: true }; },
    async deleteFile(input) { deletes.push(input.path); },
  }, provider, { connectionId: 'c' });
  let firstIdentity: string | undefined;
  for (const action of ['created', 'updated', 'deleted']) {
    const payload = { webhookEvent: `comment_${action}`, timestamp: 1796083200000,
      comment: { id: '9001', body: 'Review me' },
      issue: { id: '10001', key: 'ENG-42', fields: { project: { id: 'p' } } },
    };
    for (const offset of [0, 1]) {
      const normalized = normalizeJiraWebhook(payload, {
        config: { sharedSecret: SHARED_SECRET }, headers: { authorization: `JWT ${signJwt({ iat: NOW + offset })}` },
        method: METHOD, nowSeconds: NOW + 1, path: PATH, query: QUERY,
      });
      assert.equal(normalized.payload.issue, undefined);
      assert.deepEqual((normalized.payload._webhook as Record<string, unknown>).issue, payload.issue);
      const occurrence = await jiraCommentMcpEvent.normalize({ ...normalized, workspaceId: 'w' });
      assert.ok(occurrence);
      assert.ok(jiraCommentMcpEvent.matches({ project: 'p' }, occurrence.data));
      if (offset === 0) firstIdentity = occurrence.sourceId;
      else assert.equal(occurrence.sourceId, firstIdentity);
      if (offset === 0) {
        const result = await adapter.ingestWebhook('w', normalized);
        assert.deepEqual(result.errors, []);
        assert.deepEqual(result.paths, ['/jira/comments/9001.json']);
      }
    }
  }
  assert.deepEqual(writes, ['/jira/comments/9001.json', '/jira/comments/9001.json']);
  assert.deepEqual(deletes, ['/jira/comments/9001.json']);
});
