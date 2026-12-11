import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { emitJiraAuxiliaryFiles } from '../emit-auxiliary-files.js';
import type {
  DeleteFileInput,
  RelayFileClientLike,
  WriteFileInput,
} from '../jira-adapter.js';
import type { EmitReadInput, EmitReadResult } from '@relayfile/adapter-core';
import {
  jiraCommentByIdAliasPath,
  jiraCommentIssueRef,
  jiraCommentPath,
  jiraCommentsIndexPath,
  jiraIssueByAssigneeAliasPath,
  jiraIssueByCreatorAliasPath,
  jiraIssueByEditedPath,
  jiraIssueByIdAliasPath,
  jiraIssueByKeyAliasPath,
  jiraIssueByPriorityPath,
  jiraIssueByStatePath,
  jiraIssueByTitleAliasPath,
  jiraIssuePath,
  jiraIssuesIndexPath,
  jiraProjectByIdAliasPath,
  jiraProjectByTitleAliasPath,
  jiraProjectPath,
  jiraProjectsIndexPath,
  jiraRootIndexPath,
  jiraSprintByIdAliasPath,
  jiraSprintByTitleAliasPath,
  jiraSprintPath,
  jiraSprintsIndexPath,
} from '../path-mapper.js';
import { resources } from '../resources.js';

interface CapturingClient extends RelayFileClientLike {
  writes: WriteFileInput[];
  deletes: DeleteFileInput[];
  reads: EmitReadInput[];
  files: Map<string, string>;
  readFile?: (input: EmitReadInput) => Promise<EmitReadResult | null>;
}

function createClient(options: {
  initialFiles?: Record<string, string>;
  failWriteOn?: ReadonlySet<string>;
  noRead?: boolean;
  failReadOn?: ReadonlySet<string>;
} = {}): CapturingClient {
  const files = new Map<string, string>(Object.entries(options.initialFiles ?? {}));
  const writes: WriteFileInput[] = [];
  const deletes: DeleteFileInput[] = [];
  const reads: EmitReadInput[] = [];
  const failWriteOn = options.failWriteOn ?? new Set<string>();
  const failReadOn = options.failReadOn ?? new Set<string>();

  const client: CapturingClient = {
    writes,
    deletes,
    reads,
    files,
    async writeFile(input) {
      writes.push(input);
      if (failWriteOn.has(input.path)) {
        throw new Error(`forced write failure at ${input.path}`);
      }
      files.set(input.path, input.content);
      return { created: true };
    },
    async deleteFile(input) {
      deletes.push(input);
      files.delete(input.path);
    },
  };
  if (!options.noRead) {
    client.readFile = async (input): Promise<EmitReadResult | null> => {
      reads.push(input);
      if (failReadOn.has(input.path)) {
        throw new Error(`forced read failure at ${input.path}`);
      }
      const content = files.get(input.path);
      return content === undefined ? null : { content };
    };
  }
  return client;
}

function makeIssue(over: {
  id: string;
  key?: string;
  summary?: string;
  status?: string;
  projectKey?: string;
  updated?: string;
}): { id: string; key?: string; fields: Record<string, unknown> } {
  const fields: Record<string, unknown> = {};
  if (over.summary !== undefined) fields.summary = over.summary;
  if (over.updated !== undefined) fields.updated = over.updated;
  if (over.status) fields.status = { name: over.status };
  if (over.projectKey) fields.project = { key: over.projectKey };
  const issue: { id: string; key?: string; fields: Record<string, unknown> } = {
    id: over.id,
    fields,
  };
  if (over.key !== undefined) issue.key = over.key;
  return issue;
}

describe('emitJiraAuxiliaryFiles', () => {
  it('always writes /jira/_index.json root index on empty input', async () => {
    const client = createClient();
    const result = await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.deleted, 0);
    assert.equal(result.written, 1);
    assert.equal(client.writes.length, 1);
    assert.equal(client.writes[0]!.path, jiraRootIndexPath());
    const rows = JSON.parse(client.files.get(jiraRootIndexPath())!);
    assert.deepEqual(rows, [
      { id: 'issues', title: 'Issues' },
      { id: 'projects', title: 'Projects' },
      { id: 'sprints', title: 'Sprints' },
      { id: 'comments', title: 'Comments' },
    ]);
    assert.equal(client.deletes.length, 0);
  });

  it('emits /jira/_index.json alongside non-empty buckets', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [makeIssue({ id: '10001', key: 'KAN-1', summary: 'x' })],
    });
    assert.ok(
      client.writes.some((w) => w.path === jiraRootIndexPath()),
      'expected /jira/_index.json root index write',
    );
  });

  it('writes empty indexes for explicit empty issue, project, and sprint buckets', async () => {
    const client = createClient();
    const result = await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [],
      projects: [],
      sprints: [],
    });

    assert.deepEqual(result.errors, []);
    assert.equal(result.deleted, 0);
    assert.equal(result.written, 4);
    assert.deepEqual(
      client.writes.map((w) => w.path),
      [
        jiraRootIndexPath(),
        jiraIssuesIndexPath(),
        jiraProjectsIndexPath(),
        jiraSprintsIndexPath(),
      ],
    );
    assert.deepEqual(JSON.parse(client.files.get(jiraIssuesIndexPath())!), []);
    assert.deepEqual(JSON.parse(client.files.get(jiraProjectsIndexPath())!), []);
    assert.deepEqual(JSON.parse(client.files.get(jiraSprintsIndexPath())!), []);
  });

  it('writes canonical + by-id + by-title + by-key + by-state for an issue plus an index row', async () => {
    const client = createClient();
    const issue = makeIssue({
      id: '10001',
      key: 'KAN-42',
      summary: 'Release Plan',
      status: 'In Progress',
      projectKey: 'KAN',
      updated: '2026-05-12T00:00:00Z',
    });

    const result = await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [issue],
    });

    // 6 file writes (canonical + by-id + by-title + by-key + by-state + by-edited) + 1 issues index + 1 root index.
    assert.equal(result.written, 8);
    assert.deepEqual(result.errors, []);

    const expectedFilePaths = [
      jiraIssuePath('10001', 'Release Plan'),
      jiraIssueByIdAliasPath('10001'),
      jiraIssueByTitleAliasPath('Release Plan', '10001'),
      jiraIssueByKeyAliasPath('KAN-42'),
      jiraIssueByStatePath('In Progress', '10001'),
      jiraIssueByEditedPath('2026-05-12', '10001'),
    ];
    const writtenPaths = client.writes.map((w) => w.path);
    for (const expected of expectedFilePaths) {
      assert.ok(writtenPaths.includes(expected), `missing expected path ${expected}`);
    }
    assert.ok(writtenPaths.includes(jiraIssuesIndexPath()));

    // by-state lives under the slugged status folder.
    assert.ok(
      writtenPaths.some((p) => p.startsWith('/jira/issues/by-state/in-progress/')),
      'by-state path should be slugged to "in-progress"',
    );

    // Index row shape matches the LAYOUT contract.
    const indexBytes = client.files.get(jiraIssuesIndexPath())!;
    const rows = JSON.parse(indexBytes) as Array<{
      id: string;
      title: string;
      updated: string;
      key: string;
      state: string;
      projectKey: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, '10001');
    assert.equal(rows[0]!.title, 'Release Plan');
    assert.equal(rows[0]!.updated, '2026-05-12T00:00:00Z');
    assert.equal(rows[0]!.key, 'KAN-42');
    assert.equal(rows[0]!.state, 'In Progress');
    assert.equal(rows[0]!.projectKey, 'KAN');

    // Canonical bytes are identical at every emitted file path.
    const canonicalBytes = client.files.get(jiraIssuePath('10001', 'Release Plan'));
    for (const path of expectedFilePaths) {
      assert.equal(client.files.get(path), canonicalBytes, `bytes mismatch at ${path}`);
    }
  });

  it('reconciles prior canonical on summary rename; by-key remains stable', async () => {
    const priorPayload = {
      provider: 'jira',
      objectType: 'issue',
      objectId: '10001',
      deleted: false,
      payload: {
        id: '10001',
        key: 'KAN-42',
        fields: {
          summary: 'Old Summary',
          status: { name: 'In Progress' },
          updated: '2026-05-11T00:00:00Z',
        },
      },
    };
    const client = createClient({
      initialFiles: {
        [jiraIssueByIdAliasPath('10001')]: JSON.stringify(priorPayload),
      },
    });

    const result = await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [
        makeIssue({
          id: '10001',
          key: 'KAN-42',
          summary: 'New Summary',
          status: 'In Progress',
          updated: '2026-05-12T00:00:00Z',
        }),
      ],
    });

    const deletedPaths = client.deletes.map((d) => d.path);
    // Old canonical slug was 'old-summary'; it must be deleted.
    assert.ok(
      deletedPaths.includes(jiraIssuePath('10001', 'Old Summary')),
      `expected prior canonical in deletes, got: ${deletedPaths.join(', ')}`,
    );
    assert.ok(
      deletedPaths.includes(jiraIssueByTitleAliasPath('Old Summary', '10001')),
      `expected prior by-title alias in deletes, got: ${deletedPaths.join(', ')}`,
    );
    assert.ok(
      deletedPaths.includes(jiraIssueByEditedPath('2026-05-11', '10001')),
      `expected prior by-edited alias in deletes, got: ${deletedPaths.join(', ')}`,
    );
    // by-key didn't change → not in deletes.
    assert.ok(!deletedPaths.includes(jiraIssueByKeyAliasPath('KAN-42')));
    // by-id is the anchor → never in deletes.
    assert.ok(!deletedPaths.includes(jiraIssueByIdAliasPath('10001')));

    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraIssuePath('10001', 'New Summary')));
    assert.ok(writtenPaths.includes(jiraIssueByTitleAliasPath('New Summary', '10001')));
    assert.ok(writtenPaths.includes(jiraIssueByKeyAliasPath('KAN-42')));
    assert.ok(writtenPaths.includes(jiraIssueByEditedPath('2026-05-12', '10001')));
    assert.deepEqual(result.errors, []);
  });

  it('deletes old by-state and writes new by-state on a status transition', async () => {
    const priorPayload = {
      payload: {
        id: '10001',
        key: 'KAN-42',
        fields: {
          summary: 'Release Plan',
          status: { name: 'To Do' },
        },
      },
    };
    const client = createClient({
      initialFiles: {
        [jiraIssueByIdAliasPath('10001')]: JSON.stringify(priorPayload),
      },
    });

    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [
        makeIssue({
          id: '10001',
          key: 'KAN-42',
          summary: 'Release Plan',
          status: 'In Progress',
        }),
      ],
    });

    const deletedPaths = client.deletes.map((d) => d.path);
    assert.ok(
      deletedPaths.includes(jiraIssueByStatePath('To Do', '10001')),
      `expected old by-state path deleted, got: ${deletedPaths.join(', ')}`,
    );
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraIssueByStatePath('In Progress', '10001')));
  });

  it('emits by-title aliases for issues, projects, and sprints in one batch', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [makeIssue({ id: '10001', key: 'KAN-42', summary: 'Release Plan' })],
      projects: [{ id: '99', key: 'KAN', name: 'Kanban Project' }],
      sprints: [{ id: 7, name: 'Sprint 7', state: 'active' }],
    });

    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraIssueByTitleAliasPath('Release Plan', '10001')));
    assert.ok(writtenPaths.includes(jiraProjectByTitleAliasPath('Kanban Project', '99')));
    assert.ok(writtenPaths.includes(jiraSprintByTitleAliasPath('Sprint 7', '7')));
  });

  it('writes canonical + by-id + index row for a project record', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      projects: [{ id: '99', key: 'KAN', name: 'Kanban Project' }],
    });
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraProjectPath('99', 'Kanban Project')));
    assert.ok(writtenPaths.includes(jiraProjectByIdAliasPath('99')));
    assert.ok(writtenPaths.includes(jiraProjectByTitleAliasPath('Kanban Project', '99')));
    assert.ok(writtenPaths.includes(jiraProjectsIndexPath()));

    // Canonical and by-id bytes are identical.
    assert.equal(
      client.files.get(jiraProjectByIdAliasPath('99')),
      client.files.get(jiraProjectPath('99', 'Kanban Project')),
    );
    assert.equal(
      client.files.get(jiraProjectByTitleAliasPath('Kanban Project', '99')),
      client.files.get(jiraProjectPath('99', 'Kanban Project')),
    );

    const rows = JSON.parse(client.files.get(jiraProjectsIndexPath())!) as Array<{
      id: string;
      title: string;
      key: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, '99');
    assert.equal(rows[0]!.title, 'Kanban Project');
    assert.equal(rows[0]!.key, 'KAN');
  });

  it('reconciles stale canonical when a project is renamed', async () => {
    const priorOnDisk = {
      provider: 'jira',
      objectType: 'project',
      objectId: '99',
      deleted: false,
      payload: { id: '99', key: 'KAN', name: 'Old Name' },
    };
    const client = createClient({
      initialFiles: {
        [jiraProjectByIdAliasPath('99')]: JSON.stringify(priorOnDisk),
      },
    });
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      projects: [{ id: '99', key: 'KAN', name: 'New Name' }],
    });
    const deletedPaths = client.deletes.map((d) => d.path);
    assert.ok(
      deletedPaths.includes(jiraProjectPath('99', 'Old Name')),
      'expected old canonical path to be deleted on rename',
    );
    assert.ok(
      deletedPaths.includes(jiraProjectByTitleAliasPath('Old Name', '99')),
      'expected old by-title path to be deleted on rename',
    );
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraProjectPath('99', 'New Name')));
    assert.ok(writtenPaths.includes(jiraProjectByIdAliasPath('99')));
    assert.ok(writtenPaths.includes(jiraProjectByTitleAliasPath('New Name', '99')));
  });

  it('writes canonical + by-id + by-title + index row for a sprint record', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      sprints: [{ id: 7, name: 'Sprint 7', state: 'active' }],
    });
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraSprintPath('7', 'Sprint 7')));
    assert.ok(writtenPaths.includes(jiraSprintByIdAliasPath('7')));
    assert.ok(writtenPaths.includes(jiraSprintByTitleAliasPath('Sprint 7', '7')));
    assert.ok(writtenPaths.includes(jiraSprintsIndexPath()));

    assert.equal(
      client.files.get(jiraSprintByIdAliasPath('7')),
      client.files.get(jiraSprintPath('7', 'Sprint 7')),
    );
    assert.equal(
      client.files.get(jiraSprintByTitleAliasPath('Sprint 7', '7')),
      client.files.get(jiraSprintPath('7', 'Sprint 7')),
    );

    const rows = JSON.parse(client.files.get(jiraSprintsIndexPath())!) as Array<{
      id: string;
      title: string;
    }>;
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, '7');
    assert.equal(rows[0]!.title, 'Sprint 7');
  });

  it('reconciles stale canonical when a sprint is renamed', async () => {
    const priorOnDisk = {
      provider: 'jira',
      objectType: 'sprint',
      objectId: '7',
      deleted: false,
      payload: { id: 7, name: 'Sprint 7 — Old' },
    };
    const client = createClient({
      initialFiles: {
        [jiraSprintByIdAliasPath('7')]: JSON.stringify(priorOnDisk),
      },
    });
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      sprints: [{ id: 7, name: 'Sprint 7 — New' }],
    });
    const deletedPaths = client.deletes.map((d) => d.path);
    assert.ok(
      deletedPaths.includes(jiraSprintPath('7', 'Sprint 7 — Old')),
      'expected old canonical path to be deleted on rename',
    );
    assert.ok(
      deletedPaths.includes(jiraSprintByTitleAliasPath('Sprint 7 — Old', '7')),
      'expected old by-title path to be deleted on rename',
    );
  });

  it('emits by-assignee alias when an issue has an assignee, and reconciles on reassign', async () => {
    // First emit: issue assigned to user A.
    const client = createClient();
    const issueA = {
      id: '20001',
      key: 'KAN-77',
      fields: {
        summary: 'Routing bug',
        status: { name: 'To Do' },
        assignee: { accountId: 'acct-aaaa', displayName: 'Alice' },
        creator: { accountId: 'acct-creator', displayName: 'Creator' },
        priority: { name: 'High' },
      },
    };
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [issueA],
    });
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(
      writtenPaths.includes(jiraIssueByAssigneeAliasPath('acct-aaaa', '20001')),
      'expected by-assignee/acct-aaaa/20001.json on first emit',
    );
    assert.ok(
      writtenPaths.includes(jiraIssueByCreatorAliasPath('acct-creator', '20001')),
      'expected by-creator/acct-creator/20001.json on first emit',
    );
    assert.ok(
      writtenPaths.includes(jiraIssueByPriorityPath('High', '20001')),
      'expected by-priority/high/20001.json on first emit',
    );

    // Second emit: same issue reassigned to user B; the old by-assignee
    // alias must be deleted via by-id reconciliation.
    client.writes.length = 0;
    client.deletes.length = 0;
    const issueB = {
      ...issueA,
      fields: {
        ...issueA.fields,
        assignee: { accountId: 'acct-bbbb', displayName: 'Bob' },
        priority: { name: 'Highest' },
      },
    };
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [issueB],
    });
    const deletedPaths = client.deletes.map((d) => d.path);
    assert.ok(
      deletedPaths.includes(jiraIssueByAssigneeAliasPath('acct-aaaa', '20001')),
      'expected stale by-assignee alias to be deleted on reassign',
    );
    assert.ok(
      deletedPaths.includes(jiraIssueByPriorityPath('High', '20001')),
      'expected stale by-priority alias to be deleted on priority change',
    );
    const writtenPaths2 = client.writes.map((w) => w.path);
    assert.ok(
      writtenPaths2.includes(jiraIssueByAssigneeAliasPath('acct-bbbb', '20001')),
      'expected new by-assignee alias on reassign',
    );
    assert.ok(
      writtenPaths2.includes(jiraIssueByCreatorAliasPath('acct-creator', '20001')),
      'expected by-creator alias to remain current after reassign',
    );
    assert.ok(
      writtenPaths2.includes(jiraIssueByPriorityPath('Highest', '20001')),
      'expected new by-priority alias on priority change',
    );
  });

  it('writes a comment at the nested /jira/issues/<issueIdOrKey>/comments path', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      comments: [
        { id: '500', body: 'lgtm', issueIdOrKey: 'KAN-42' },
      ],
    });
    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraCommentPath('500', 'KAN-42')));
    assert.ok(writtenPaths.includes('/jira/issues/KAN-42/comments/500.json'));
  });

  it('drops the index row when an issue tombstone arrives (no ghost entries)', async () => {
    // Regression for the Devin finding on PR #78: planIssueDelete must
    // call `IndexFileReconciler.remove(id)` alongside the file deletes
    // or `_index.json` accumulates entries for records whose canonical
    // and alias files are gone.
    const priorPayload = {
      payload: {
        id: '10001',
        key: 'KAN-42',
        fields: {
          summary: 'Release Plan',
          status: { name: 'In Progress' },
        },
      },
    };
    const priorIndex = [
      {
        id: '10001',
        title: 'Release Plan',
        updated: '2026-05-12T00:00:00Z',
        key: 'KAN-42',
        state: 'In Progress',
        projectKey: 'KAN',
      },
      {
        id: '10002',
        title: 'Other',
        updated: '2026-05-11T00:00:00Z',
        key: 'KAN-43',
        state: 'To Do',
        projectKey: 'KAN',
      },
    ];
    const client = createClient({
      initialFiles: {
        [jiraIssueByIdAliasPath('10001')]: JSON.stringify(priorPayload),
        [jiraIssuesIndexPath()]: JSON.stringify(priorIndex),
      },
    });

    await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [{ id: '10001', _deleted: true }],
    });

    // Every alias and the canonical record dropped.
    const deletedPaths = new Set(client.deletes.map((d) => d.path));
    for (const expected of [
      jiraIssuePath('10001', 'Release Plan'),
      jiraIssueByIdAliasPath('10001'),
      jiraIssueByKeyAliasPath('KAN-42'),
      jiraIssueByStatePath('In Progress', '10001'),
    ]) {
      assert.ok(deletedPaths.has(expected), `expected delete at ${expected}`);
    }

    // Index file got rewritten without the deleted row.
    const indexWrite = client.writes.find((w) => w.path === jiraIssuesIndexPath());
    assert.ok(indexWrite, 'expected an index write after delete to prune the row');
    const writtenRows = JSON.parse(indexWrite!.content) as Array<{ id: string }>;
    assert.deepEqual(
      writtenRows.map((r) => r.id),
      ['10002'],
      'deleted issue id should no longer appear in the index',
    );
  });

  it('degrades to no reconciliation when the client lacks readFile', async () => {
    const client = createClient({ noRead: true });
    const result = await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [
        makeIssue({
          id: '10001',
          key: 'KAN-42',
          summary: 'Release Plan',
          status: 'In Progress',
        }),
      ],
    });

    // No reconciliation deletes happened because reads aren't supported.
    assert.equal(client.deletes.length, 0);
    assert.deepEqual(result.errors, []);

    const writtenPaths = client.writes.map((w) => w.path);
    assert.ok(writtenPaths.includes(jiraIssueByIdAliasPath('10001')));
    assert.ok(writtenPaths.includes(jiraIssueByKeyAliasPath('KAN-42')));
  });

  it('captures per-path write failures in errors without aborting the fan-out', async () => {
    const failingPath = jiraIssueByKeyAliasPath('KAN-42');
    const client = createClient({ failWriteOn: new Set([failingPath]) });

    const result = await emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1',
      issues: [
        makeIssue({
          id: '10001',
          key: 'KAN-42',
          summary: 'Release Plan',
          status: 'In Progress',
        }),
      ],
    });

    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]!.path, failingPath);
    assert.match(result.errors[0]!.error, /forced write failure/);

    // The remaining paths landed, including by-id (the anchor).
    assert.ok(client.files.has(jiraIssueByIdAliasPath('10001')));
    assert.ok(client.files.has(jiraIssueByStatePath('In Progress', '10001')));
    assert.ok(client.files.has(jiraIssuesIndexPath()));
  });
});

describe('comment discovery reconciliation', () => {
  const rows = (client: CapturingClient, issue?: string): Array<Record<string, unknown>> =>
    JSON.parse(client.files.get(jiraCommentsIndexPath(issue)) ?? '[]');

  it('keeps sorted global and parent indexes, a stable full-payload alias, and unrelated comments on move/delete', async () => {
    const client = createClient();
    const emit = (comments: Parameters<typeof emitJiraAuxiliaryFiles>[1]['comments']) =>
      emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: comments ?? [] });
    await emit([{ id: '501', body: 'other', issueIdOrKey: 'KAN-1', updated: '2026-10-01' }]);
    await emit([{ id: '500', body: 'first', issue: { id: '10000', key: 'KAN-1' }, updated: '2026-10-02' }]);
    assert.deepEqual(rows(client).map((row) => row.id), ['500', '501']);
    assert.deepEqual(rows(client, 'KAN-1').map((row) => row.id), ['500', '501']);
    const oldPath = jiraCommentPath('500', 'KAN-1');
    const aliasPath = jiraCommentByIdAliasPath('500');
    assert.equal(client.files.get(aliasPath), client.files.get(oldPath));
    assert.equal(resources.find((entry) => entry.name === 'comments')?.sampleIndexPath, jiraCommentsIndexPath());

    await emit([{ id: '500', body: 'moved', issueKey: 'OPS-2', updated: '2026-10-03' }]);
    const newPath = jiraCommentPath('500', 'OPS-2');
    assert.equal(client.files.has(oldPath), false);
    assert.equal(client.files.get(aliasPath), client.files.get(newPath));
    const alias = JSON.parse(client.files.get(aliasPath)!);
    assert.equal(alias.path, newPath);
    assert.equal(alias.canonicalPath, newPath);
    assert.equal(alias.provider, 'jira');
    assert.equal(alias.objectType, 'comment');
    assert.equal(alias.objectId, '500');
    assert.equal(jiraCommentIssueRef(alias.payload), 'OPS-2');
    assert.deepEqual(rows(client, 'KAN-1').map((row) => row.id), ['501']);
    assert.deepEqual(rows(client, 'OPS-2').map((row) => row.id), ['500']);
    assert.equal(rows(client).find((row) => row.id === '500')?.canonicalPath, newPath);
    assert.ok(rows(client).every((row) => typeof row.title === 'string' && typeof row.updated === 'string'));

    await emit([{ id: '500', _deleted: true }]);
    assert.equal(client.files.has(aliasPath), false);
    assert.equal(client.files.has(newPath), false);
    assert.deepEqual(rows(client).map((row) => row.id), ['501']);
    assert.deepEqual(rows(client, 'OPS-2'), []);
    assert.ok(client.files.has(jiraCommentPath('501', 'KAN-1')));
  });

  it('migrates a legacy flat comment through its stable alias and retains parent context for sparse updates', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', body: 'orphan' }] });
    assert.ok(client.files.has(jiraCommentPath('500')));
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', body: 'resolved', issueId: '10000' }] });
    assert.equal(client.files.has(jiraCommentPath('500')), false);
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', body: 'sparse edit' }] });
    assert.ok(client.files.has(jiraCommentPath('500', '10000')));
    assert.equal(rows(client)[0]?.issueIdOrKey, '10000');
  });

  it('uses the last mutation for repeated ids without resurrecting a deleted index row', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [
      { id: '500', issueIdOrKey: 'KAN-1', body: 'created' },
      { id: '500', _deleted: true },
    ] });
    assert.deepEqual(rows(client), []);
    assert.deepEqual(rows(client, 'KAN-1'), []);
    assert.equal(client.files.has(jiraCommentByIdAliasPath('500')), false);
    assert.equal(client.files.has(jiraCommentPath('500', 'KAN-1')), false);
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [
      { id: '500', _deleted: true, issueIdOrKey: 'KAN-1' },
      { id: '500', issueIdOrKey: 'OPS-2', body: 'recreated' },
    ] });
    assert.equal(rows(client)[0]?.issueIdOrKey, 'OPS-2');
    assert.deepEqual(rows(client, 'KAN-1'), []);
    assert.equal(rows(client, 'OPS-2')[0]?.id, '500');
  });

  it('reports index failures without dropping successful comment writes', async () => {
    const client = createClient({ failWriteOn: new Set([jiraCommentsIndexPath()]) });
    const result = await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey: 'KAN-1' }] });
    assert.ok(result.errors.some((error) => error.path === jiraCommentsIndexPath()));
    assert.ok(client.files.has(jiraCommentPath('500', 'KAN-1')));
    assert.equal(client.files.has(jiraCommentByIdAliasPath('500')), false, 'alias advances only after indexes succeed');
  });

  it('materializes an explicit empty comment index without erasing existing rows', async () => {
    const client = createClient();
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [] });
    assert.equal(client.files.get(jiraCommentsIndexPath()), '[]\n');
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey: 'KAN-1' }] });
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [] });
    assert.deepEqual(rows(client).map((row) => row.id), ['500']);
  });

  it('uses batch-local parents for write-only clients without overwriting unreadable indexes', async () => {
    const peerRows = JSON.stringify([{ id: '501', title: 'Peer', updated: '', issueIdOrKey: 'KAN-1' }]);
    const client = createClient({ noRead: true, initialFiles: {
      [jiraCommentsIndexPath()]: peerRows,
      [jiraCommentsIndexPath('KAN-1')]: peerRows,
    } });
    const result = await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [
      { id: '500', issueKey: 'KAN-1' }, { id: '500', _deleted: true },
      { id: '502', issueKey: 'KAN-1' }, { id: '502', issueKey: 'OPS-2' },
    ] });
    assert.ok(result.errors.some((error) => error.path === jiraCommentsIndexPath()));
    assert.equal(client.files.has(jiraCommentPath('500', 'KAN-1')), false);
    assert.equal(client.files.has(jiraCommentPath('502', 'KAN-1')), false);
    assert.ok(client.files.has(jiraCommentPath('502', 'OPS-2')));
    assert.equal(client.files.get(jiraCommentsIndexPath()), peerRows);
    assert.equal(client.files.get(jiraCommentsIndexPath('KAN-1')), peerRows);
    assert.equal(client.files.has(jiraCommentByIdAliasPath('500')), false);
  });

  it('retries old-parent index cleanup before advancing a moved comment alias', async () => {
    const failures = new Set<string>();
    const client = createClient({ failWriteOn: failures });
    const emit = (issueKey: string) => emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey }] });
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '501', issueKey: 'KAN-1' }] });
    await emit('KAN-1');
    failures.add(jiraCommentsIndexPath('KAN-1'));
    const failed = await emit('OPS-2');
    assert.ok(failed.errors.some((error) => error.path === jiraCommentsIndexPath('KAN-1')));
    assert.equal(jiraCommentIssueRef(JSON.parse(client.files.get(jiraCommentByIdAliasPath('500'))!).payload), 'KAN-1');
    failures.clear();
    assert.deepEqual((await emit('OPS-2')).errors, []);
    assert.deepEqual(rows(client, 'KAN-1').map((row) => row.id), ['501']);
    assert.equal(jiraCommentIssueRef(JSON.parse(client.files.get(jiraCommentByIdAliasPath('500'))!).payload), 'OPS-2');
  });

  it('leaves both trees intact when the move checkpoint cannot be written', async () => {
    const failures = new Set<string>();
    const client = createClient({ failWriteOn: failures });
    const emit = (issueKey: string) => emitJiraAuxiliaryFiles(client, {
      workspaceId: 'ws-1', comments: [{ id: '500', issueKey }],
    });
    await emit('KAN-1');
    const before = new Map(client.files);
    const alias = jiraCommentByIdAliasPath('500');
    failures.add(alias);
    assert.ok((await emit('OPS-2')).errors.some(({ path }) => path === alias));
    assert.deepEqual(client.files, before);
    failures.clear();
    assert.deepEqual((await emit('OPS-2')).errors, []);
    assert.equal(client.files.get(alias), client.files.get(jiraCommentPath('500', 'OPS-2')));
  });

  it('cleans both parents on an ID-only deletion after a partial move', async () => {
    const failures = new Set<string>();
    const client = createClient({ failWriteOn: failures });
    const emit = (comments: NonNullable<Parameters<typeof emitJiraAuxiliaryFiles>[1]['comments']>) =>
      emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments });
    await emit([{ id: '501', issueKey: 'KAN-1' }, { id: '502', issueKey: 'OPS-2' }]);
    const peers = new Map(client.files);
    await emit([{ id: '500', issueKey: 'KAN-1' }]);
    failures.add(jiraCommentsIndexPath());
    const move = await emit([{ id: '500', issueKey: 'OPS-2' }]);
    assert.ok(move.errors.some(({ path }) => path === jiraCommentsIndexPath()));
    assert.ok(client.files.has(jiraCommentPath('500', 'OPS-2')));
    assert.ok(rows(client, 'OPS-2').some(({ id }) => id === '500'));

    failures.clear();
    failures.add(jiraCommentsIndexPath('OPS-2'));
    const deletion = [{ id: '500', _deleted: true as const }];
    assert.ok((await emit(deletion)).errors.some(({ path }) => path === jiraCommentsIndexPath('OPS-2')));
    failures.clear();
    assert.deepEqual((await emit(deletion)).errors, []);
    assert.deepEqual(client.files, peers);
  });

  it('retains a sparse deletion retry anchor until all comment indexes are updated', async () => {
    const failures = new Set<string>();
    const client = createClient({ failWriteOn: failures });
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey: 'KAN-1' }] });
    failures.add(jiraCommentsIndexPath());
    const deleted = [{ id: '500', _deleted: true as const }];
    assert.ok((await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: deleted })).errors.length);
    assert.ok(client.files.has(jiraCommentByIdAliasPath('500')));
    failures.clear();
    assert.deepEqual((await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: deleted })).errors, []);
    assert.deepEqual(rows(client), []);
    assert.deepEqual(rows(client, 'KAN-1'), []);
    assert.equal(client.files.has(jiraCommentByIdAliasPath('500')), false);
  });

  it('reports failed index and alias reads without erasing peer rows or advancing reconciliation', async () => {
    const failures = new Set<string>();
    const client = createClient({ failReadOn: failures });
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [
      { id: '500', issueKey: 'KAN-1' }, { id: '501', issueKey: 'KAN-1' },
    ] });
    const baseline = client.files.get(jiraCommentsIndexPath());
    failures.add(jiraCommentsIndexPath());
    const result = await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey: 'OPS-2' }] });
    assert.ok(result.errors.some((error) => error.path === jiraCommentsIndexPath()));
    assert.equal(client.files.get(jiraCommentsIndexPath()), baseline);
    assert.equal(jiraCommentIssueRef(JSON.parse(client.files.get(jiraCommentByIdAliasPath('500'))!).payload), 'KAN-1');
    failures.clear();
    failures.add(jiraCommentByIdAliasPath('500'));
    assert.ok((await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', issueKey: 'OPS-2' }] })).errors.some((error) => error.path === jiraCommentByIdAliasPath('500')));
    assert.equal(jiraCommentIssueRef(JSON.parse(client.files.get(jiraCommentByIdAliasPath('500'))!).payload), 'KAN-1');
  });

  it('reports deferred aliases so targeted retries finish identity before a later sparse deletion', async () => {
    const failures = new Set([jiraCommentsIndexPath()]);
    const client = createClient({ failWriteOn: failures });
    const comment = { id: '500', issueKey: 'KAN-1', body: 'Created' };
    const failed = await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [comment] });
    const failedPaths = new Set(failed.errors.map((error) => error.path));
    assert.ok(failedPaths.has(jiraCommentsIndexPath()));
    assert.ok(failedPaths.has(jiraCommentByIdAliasPath('500')), 'every deferred alias must be reported to targeted retriers');
    assert.equal(client.files.has(jiraCommentByIdAliasPath('500')), false);
    failures.clear();
    assert.deepEqual((await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [comment] })).errors, []);
    assert.ok(client.files.has(jiraCommentByIdAliasPath('500')));
    assert.deepEqual((await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [{ id: '500', _deleted: true }] })).errors, []);
    assert.equal(client.files.has(jiraCommentPath('500', 'KAN-1')), false);
    assert.deepEqual(rows(client, 'KAN-1'), []);
  });

  it('preserves legacy peer rows with updatedAt and no title/updated', async () => {
    const client = createClient({ initialFiles: {
      [jiraCommentsIndexPath()]: JSON.stringify([
        { id: '501', path: jiraCommentPath('501', 'KAN-1'), issueIdOrKey: 'KAN-1', updatedAt: '2026-10-03' },
      ]),
    } });
    await emitJiraAuxiliaryFiles(client, { workspaceId: 'ws-1', comments: [
      { id: '500', issueIdOrKey: 'KAN-1', updated: '2026-10-02' },
    ] });
    assert.deepEqual(rows(client).map((row) => row.id), ['501', '500']);
    assert.equal(rows(client)[0]?.title, 'Comment 501');
    assert.equal(rows(client)[0]?.updated, '2026-10-03');
  });
});
