import assert from 'node:assert/strict';
import test from 'node:test';

import {
  LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT,
  LINEAR_AGENT_SESSION_READ_REPLY_COUNT,
  LINEAR_GET_AGENT_SESSION_QUERY,
  LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY,
  LINEAR_GET_ISSUE_DELEGATE_QUERY,
  LINEAR_ISSUE_FIELDS,
  parseLinearAgentSessionRead,
  parseLinearIssueDelegateRead,
} from './index.js';

const compact = (query: string) => query.replace(/\s+/gu, '');
const MALFORMED = { ok: false, errorCodes: [], reason: 'malformed' };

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

const activity = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  createdAt: '2026-12-30T10:01:00.000Z',
  signal: null,
  content: { __typename: 'AgentActivityPromptContent', body: 'Please continue' },
  ...overrides,
});

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 'session-1',
  status: 'active',
  createdAt: '2026-12-30T10:00:00.000Z',
  updatedAt: '2026-12-30T10:01:00.000Z',
  appUser: { id: 'app-user-1' },
  issue: issue(),
  comment: {
    id: 'comment-1', body: 'Please take this', createdAt: '2026-12-30T09:59:00.000Z', user: { id: 'user-1', name: 'Ada' },
    children: { nodes: [{ id: 'comment-2', body: 'More detail', user: { id: 'user-1', name: 'Ada' } }] },
  },
  activities: {
    nodes: [
      activity('activity-2', { signal: 'stop', content: { __typename: 'AgentActivityPromptContent', body: '' } }),
      activity('activity-1', { createdAt: '2026-12-30T10:00:30.000Z', content: { __typename: 'AgentActivityThoughtContent' } }),
    ],
  },
  ...overrides,
});

const sessionResponse = (overrides: Record<string, unknown> = {}) => ({ data: { viewer: { id: 'app-user-1' }, agentSession: session(overrides) } });

test('both reads ask for the viewer and the issue delegate, and use the shared issue fields', () => {
  for (const query of [LINEAR_GET_AGENT_SESSION_QUERY, LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY, LINEAR_GET_ISSUE_DELEGATE_QUERY]) {
    assert.match(compact(query), /viewer\{id\}/u);
    assert.match(compact(query), /delegate\{id\}/u);
    assert.ok(compact(query).includes(compact(LINEAR_ISSUE_FIELDS)));
  }
  assert.ok(compact(LINEAR_GET_AGENT_SESSION_QUERY).includes('agentSession(id:$id){idstatuscreatedAtupdatedAtappUser{id}'));
});

test('the session read asks for the most recent activities and replies (first, which Linear returns newest first), never the oldest', () => {
  for (const query of [LINEAR_GET_AGENT_SESSION_QUERY, LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY].map(compact)) {
    for (const part of ['status', 'appUser{id}', 'comment{', `children(first:${LINEAR_AGENT_SESSION_READ_REPLY_COUNT},orderBy:createdAt)`,
      `activities(first:${LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT},orderBy:createdAt)`, 'signal', '...onAgentActivityPromptContent{body}']) {
      assert.ok(query.includes(part), part);
    }
    assert.doesNotMatch(query, /\(last:/u);
  }
});

test('the with-activity read also asks for one activity of the session by id', () => {
  const query = compact(LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY);
  assert.ok(query.includes('queryGetAgentSession($id:String!,$activityId:ID!)'));
  assert.ok(query.includes('requestedActivity:activities(first:1,filter:{id:{eq:$activityId}}){nodes{idcreatedAtsignalcontent{'));
  assert.ok(!compact(LINEAR_GET_AGENT_SESSION_QUERY).includes('requestedActivity'));
});

test('parses a session: viewer, status, app user, issue with delegate, thread and activities newest first', () => {
  assert.deepEqual(parseLinearAgentSessionRead(sessionResponse()), {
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
        { id: 'activity-2', createdAt: '2026-12-30T10:01:00.000Z', signal: 'stop', type: 'AgentActivityPromptContent', body: '' },
        { id: 'activity-1', createdAt: '2026-12-30T10:00:30.000Z', type: 'AgentActivityThoughtContent' },
      ],
    },
  });
});

test('the requested activity is parsed when Linear has it, and null when Linear answers that the session has none with that id', () => {
  const found = parseLinearAgentSessionRead(sessionResponse({ requestedActivity: { nodes: [activity('activity-9', { signal: 'stop' })] } }));
  assert.equal(found.ok, true);
  if (found.ok) {
    assert.deepEqual(found.session.requestedActivity, {
      id: 'activity-9', createdAt: '2026-12-30T10:01:00.000Z', signal: 'stop', type: 'AgentActivityPromptContent', body: 'Please continue',
    });
  }
  const none = parseLinearAgentSessionRead(sessionResponse({ requestedActivity: { nodes: [] } }));
  assert.equal(none.ok, true);
  if (none.ok) assert.equal(none.session.requestedActivity, null);
  const notAsked = parseLinearAgentSessionRead(sessionResponse());
  assert.equal(notAsked.ok, true);
  if (notAsked.ok) assert.equal('requestedActivity' in notAsked.session, false);
});

test('a session Linear says it has no issue or comment for parses with no issue and no replies', () => {
  const read = parseLinearAgentSessionRead(sessionResponse({ issue: null, comment: null, activities: { nodes: [] } }));
  assert.deepEqual(read, {
    ok: true,
    viewerId: 'app-user-1',
    session: { id: 'session-1', status: 'active', createdAt: '2026-12-30T10:00:00.000Z', updatedAt: '2026-12-30T10:01:00.000Z',
      appUserId: 'app-user-1', replies: [], activities: [] },
  });
});

test('any GraphQL error is a failure with its codes, even when data came back with it (a partial answer)', () => {
  const rateLimited = { errors: [{ message: 'Rate limited', extensions: { code: 'RATELIMITED' } }] };
  assert.deepEqual(parseLinearAgentSessionRead(rateLimited), { ok: false, errorCodes: ['RATELIMITED'], reason: 'graphql_errors' });
  assert.deepEqual(parseLinearIssueDelegateRead(rateLimited), { ok: false, errorCodes: ['RATELIMITED'], reason: 'graphql_errors' });
  const missing = { data: null, errors: [{ message: 'Entity not found', extensions: { code: 'INPUT_ERROR' } }] };
  assert.deepEqual(parseLinearAgentSessionRead(missing), { ok: false, errorCodes: ['INPUT_ERROR'], reason: 'graphql_errors' });
  assert.deepEqual(parseLinearIssueDelegateRead(missing), { ok: false, errorCodes: ['INPUT_ERROR'], reason: 'graphql_errors' });
  // Complete-looking data with an error: the failed field may be any of them.
  const partial = { ...sessionResponse(), errors: [{ message: 'Field failed', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] };
  assert.deepEqual(parseLinearAgentSessionRead(partial), { ok: false, errorCodes: ['INTERNAL_SERVER_ERROR'], reason: 'graphql_errors' });
  const partialIssue = { data: { viewer: { id: 'v' }, issue: issue({ delegate: null }) }, errors: [{ message: 'delegate failed' }] };
  assert.deepEqual(parseLinearIssueDelegateRead(partialIssue), { ok: false, errorCodes: [], reason: 'graphql_errors' });
});

test('a null or missing session or issue is a failure, never "absent": Linear declares both non-null', () => {
  for (const data of [{ viewer: { id: 'v' }, agentSession: null }, { viewer: { id: 'v' } }]) {
    assert.deepEqual(parseLinearAgentSessionRead({ data }), MALFORMED);
  }
  for (const data of [{ viewer: { id: 'v' }, issue: null }, { viewer: { id: 'v' } }]) {
    assert.deepEqual(parseLinearIssueDelegateRead({ data }), MALFORMED);
  }
});

test('a session answer missing anything the query asked for is a failure, not a definite answer', () => {
  const broken: Array<[string, Record<string, unknown>]> = [
    ['no status', { status: undefined }],
    ['no app user', { appUser: null }],
    ['no times', { updatedAt: undefined }],
    ['no activities list', { activities: null }],
    ['activities without nodes', { activities: {} }],
    ['an activity without its signal field', { activities: { nodes: [{ id: 'a', createdAt: 't', content: { __typename: 'AgentActivityPromptContent', body: '' } }] } }],
    ['an activity without content', { activities: { nodes: [{ id: 'a', createdAt: 't', signal: null }] } }],
    ['a prompt without its body', { activities: { nodes: [activity('a', { content: { __typename: 'AgentActivityPromptContent' } })] } }],
    ['a broken activity among good ones', { activities: { nodes: [activity('a'), { id: 'b' }] } }],
    ['no issue field', { issue: undefined }],
    ['an issue without its delegate field', { issue: issue({ delegate: undefined }) }],
    ['an issue without its assignee field', { issue: issue({ assignee: undefined }) }],
    ['an issue without labels', { issue: issue({ labels: null }) }],
    ['no comment field', { comment: undefined }],
    ['a comment without replies', { comment: { id: 'c', body: 'x', children: null } }],
    ['a broken reply', { comment: { id: 'c', body: 'x', children: { nodes: [{ id: 'r' }] } } }],
    ['two requested activities', { requestedActivity: { nodes: [activity('a'), activity('b')] } }],
    ['a requested activity without nodes', { requestedActivity: {} }],
  ];
  for (const [name, overrides] of broken) {
    const agentSession = { ...session(), ...overrides };
    for (const key of Object.keys(overrides)) if (overrides[key] === undefined) delete (agentSession as Record<string, unknown>)[key];
    assert.deepEqual(parseLinearAgentSessionRead({ data: { viewer: { id: 'v' }, agentSession } }), MALFORMED, name);
  }
  assert.deepEqual(parseLinearAgentSessionRead({ data: { agentSession: session() } }), MALFORMED, 'no viewer');
  for (const response of [null, 'text', 42, [], {}, { data: [] }, { errors: 'oops', data: { viewer: { id: 'v' }, agentSession: session() } }]) {
    assert.deepEqual(parseLinearAgentSessionRead(response), MALFORMED);
  }
});

test('parses an issue delegate read: viewer, assignee and delegate, and null for "none"', () => {
  assert.deepEqual(parseLinearIssueDelegateRead({ data: { viewer: { id: 'app-user-1' }, issue: issue({ delegate: null, labels: { nodes: [] } }) } }), {
    ok: true,
    viewerId: 'app-user-1',
    issue: {
      id: 'issue-1', identifier: 'ENG-42', title: 'Fix the importer', description: 'Steps to reproduce',
      url: 'https://linear.app/acme/issue/ENG-42/fix-the-importer', team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
      project: { id: 'project-1', name: 'Imports' }, labels: [], assigneeId: 'user-1',
    },
  });
});

test('an issue answer missing its delegate, assignee, labels or title is a failure, not "not delegated"', () => {
  for (const [name, overrides] of [['no delegate field', { delegate: undefined }], ['no assignee field', { assignee: undefined }],
    ['a delegate without an id', { delegate: {} }], ['no labels', { labels: undefined }], ['a label without a name', { labels: { nodes: [{ id: 'l' }] } }],
    ['no title', { title: undefined }]] as Array<[string, Record<string, unknown>]>) {
    const body = issue(overrides);
    for (const key of Object.keys(overrides)) if (overrides[key] === undefined) delete (body as Record<string, unknown>)[key];
    assert.deepEqual(parseLinearIssueDelegateRead({ data: { viewer: { id: 'v' }, issue: body } }), MALFORMED, name);
  }
});

test('a full label page is reported as possibly truncated; a null description reads as empty', () => {
  const labels = { nodes: Array.from({ length: 20 }, (_, index) => ({ id: `l${index}`, name: `label-${index}` })) };
  const read = parseLinearIssueDelegateRead({ data: { viewer: { id: 'v' }, issue: issue({ labels, description: null }) } });
  assert.equal(read.ok, true);
  if (read.ok) {
    assert.equal(read.issue.labelsTruncated, true);
    assert.equal(read.issue.labels.length, 20);
    assert.equal(read.issue.description, '');
  }
});

test('the parsers never throw', () => {
  const hostile = { get data() { throw new Error('boom'); } };
  assert.deepEqual(parseLinearAgentSessionRead(hostile), MALFORMED);
  assert.deepEqual(parseLinearIssueDelegateRead(hostile), MALFORMED);
});
