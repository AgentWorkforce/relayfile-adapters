import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT,
  LINEAR_GET_AGENT_SESSION_QUERY,
  LINEAR_GET_ISSUE_DELEGATION_QUERY,
  LINEAR_ISSUE_FIELDS,
  parseLinearAgentSessionRead,
  parseLinearIssueDelegationRead,
} from './index.js';

const compact = (query: string) => query.replace(/\s+/gu, '');

const issue = (overrides: Record<string, unknown> = {}) => ({
  id: 'issue-1',
  identifier: 'ENG-42',
  title: 'Fix the importer',
  description: 'Steps to reproduce',
  url: 'https://linear.app/acme/issue/ENG-42/fix-the-importer',
  team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
  project: { id: 'project-1', name: 'Imports' },
  labels: { nodes: [{ id: 'label-1', name: 'bug' }] },
  assignee: { id: 'user-1' },
  delegate: { id: 'app-user-1' },
  ...overrides,
});

test('both reads ask for the viewer and the issue delegate, and use the shared issue fields', () => {
  for (const query of [LINEAR_GET_AGENT_SESSION_QUERY, LINEAR_GET_ISSUE_DELEGATION_QUERY]) {
    assert.match(compact(query), /viewer\{id\}/u);
    assert.match(compact(query), /delegate\{id\}/u);
    assert.ok(compact(query).includes(compact(LINEAR_ISSUE_FIELDS)));
  }
  assert.ok(compact(LINEAR_GET_AGENT_SESSION_QUERY).includes('agentSession(id:$id){idstatuscreatedAtupdatedAtappUser{id}'));
});

test('the session read asks for its status, thread and recent activities with signal and prompt body', () => {
  const query = compact(LINEAR_GET_AGENT_SESSION_QUERY);
  for (const part of ['status', 'appUser{id}', 'comment{', 'children(first:50)', `activities(last:${LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT})`,
    'signal', '...onAgentActivityPromptContent{body}']) {
    assert.ok(query.includes(part), part);
  }
});

test('parses a session: viewer, status, app user, issue with delegate, thread and activities', () => {
  const read = parseLinearAgentSessionRead({
    data: {
      viewer: { id: 'app-user-1' },
      agentSession: {
        id: 'session-1',
        status: 'active',
        createdAt: '2026-12-30T10:00:00.000Z',
        updatedAt: '2026-12-30T10:01:00.000Z',
        appUser: { id: 'app-user-1' },
        issue: issue(),
        comment: {
          id: 'comment-1', body: 'Please take this', createdAt: '2026-12-30T09:59:00.000Z', user: { id: 'user-1', name: 'Ada' },
          children: { nodes: [{ id: 'comment-2', body: 'More detail', user: { id: 'user-1', name: 'Ada' } }, { id: 'broken' }] },
        },
        activities: {
          nodes: [
            { id: 'activity-1', createdAt: '2026-12-30T10:00:30.000Z', signal: null, content: { __typename: 'AgentActivityThoughtContent' } },
            { id: 'activity-2', createdAt: '2026-12-30T10:01:00.000Z', signal: 'stop', content: { __typename: 'AgentActivityPromptContent', body: '' } },
          ],
        },
      },
    },
  });
  assert.deepEqual(read, {
    ok: true,
    viewerId: 'app-user-1',
    session: {
      id: 'session-1',
      status: 'active',
      createdAt: '2026-12-30T10:00:00.000Z',
      updatedAt: '2026-12-30T10:01:00.000Z',
      appUserId: 'app-user-1',
      issue: {
        id: 'issue-1', identifier: 'ENG-42', title: 'Fix the importer', description: 'Steps to reproduce',
        url: 'https://linear.app/acme/issue/ENG-42/fix-the-importer', team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
        project: { id: 'project-1', name: 'Imports' }, labels: ['bug'], assigneeId: 'user-1', delegateId: 'app-user-1',
      },
      comment: { id: 'comment-1', body: 'Please take this', createdAt: '2026-12-30T09:59:00.000Z', userId: 'user-1', userName: 'Ada' },
      replies: [{ id: 'comment-2', body: 'More detail', userId: 'user-1', userName: 'Ada' }],
      activities: [
        { id: 'activity-1', createdAt: '2026-12-30T10:00:30.000Z', type: 'AgentActivityThoughtContent' },
        { id: 'activity-2', createdAt: '2026-12-30T10:01:00.000Z', signal: 'stop', type: 'AgentActivityPromptContent', body: '' },
      ],
    },
  });
});

test('a session Linear does not have is session: null, not a failure', () => {
  assert.deepEqual(parseLinearAgentSessionRead({ data: { viewer: { id: 'app-user-1' }, agentSession: null } }),
    { ok: true, viewerId: 'app-user-1', session: null });
});

test('a session read with errors or without the viewer is a failure carrying Linear error codes', () => {
  assert.deepEqual(parseLinearAgentSessionRead({ errors: [{ message: 'Rate limited', extensions: { code: 'RATELIMITED' } }] }),
    { ok: false, errorCodes: ['RATELIMITED'], reason: 'graphql_errors' });
  assert.deepEqual(parseLinearAgentSessionRead({ data: { agentSession: { id: 'session-1', status: 'active' } } }),
    { ok: false, errorCodes: [], reason: 'malformed' });
  assert.deepEqual(parseLinearAgentSessionRead({ data: { viewer: { id: 'v' }, agentSession: { id: 'session-1' } } }),
    { ok: false, errorCodes: [], reason: 'malformed' });
  for (const response of [null, 'text', 42, [], {}]) {
    assert.equal(parseLinearAgentSessionRead(response).ok, false);
  }
});

test('a session without an issue, comment or activities still parses, with empty lists', () => {
  const read = parseLinearAgentSessionRead({ data: { viewer: { id: 'v' }, agentSession: { id: 's', status: 'pending' } } });
  assert.deepEqual(read, { ok: true, viewerId: 'v', session: { id: 's', status: 'pending', replies: [], activities: [] } });
});

test('parses an issue delegation: viewer, assignee and delegate', () => {
  assert.deepEqual(parseLinearIssueDelegationRead({ data: { viewer: { id: 'app-user-1' }, issue: issue({ delegate: null, labels: { nodes: [] } }) } }), {
    ok: true,
    viewerId: 'app-user-1',
    issue: {
      id: 'issue-1', identifier: 'ENG-42', title: 'Fix the importer', description: 'Steps to reproduce',
      url: 'https://linear.app/acme/issue/ENG-42/fix-the-importer', team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
      project: { id: 'project-1', name: 'Imports' }, labels: [], assigneeId: 'user-1',
    },
  });
});

test('an issue Linear does not have is issue: null; an unreadable issue is a failure', () => {
  assert.deepEqual(parseLinearIssueDelegationRead({ data: { viewer: { id: 'v' }, issue: null } }), { ok: true, viewerId: 'v', issue: null });
  assert.deepEqual(parseLinearIssueDelegationRead({ data: { viewer: { id: 'v' }, issue: { id: 'issue-1' } } }),
    { ok: false, errorCodes: [], reason: 'malformed' });
  assert.deepEqual(parseLinearIssueDelegationRead({ errors: [{ message: 'Entity not found', extensions: { code: 'INPUT_ERROR' } }], data: null }),
    { ok: false, errorCodes: ['INPUT_ERROR'], reason: 'graphql_errors' });
});

test('a full label page is reported as possibly truncated; a missing description reads as empty', () => {
  const labels = { nodes: Array.from({ length: 20 }, (_, index) => ({ id: `l${index}`, name: `label-${index}` })) };
  const read = parseLinearIssueDelegationRead({ data: { viewer: { id: 'v' }, issue: issue({ labels, description: null }) } });
  assert.equal(read.ok, true);
  if (read.ok) {
    assert.equal(read.issue?.labelsTruncated, true);
    assert.equal(read.issue?.labels.length, 20);
    assert.equal(read.issue?.description, '');
  }
});
