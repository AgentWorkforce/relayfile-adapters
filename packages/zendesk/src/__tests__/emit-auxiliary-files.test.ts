import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { AuxiliaryEmitterClient } from '@relayfile/adapter-core';

import { ZENDESK_INDEX_MAX_ROWS, emitZendeskAuxiliaryFiles } from '../emit-auxiliary-files.js';
import {
  computeZendeskPath,
  normalizeNangoZendeskModel,
  zendeskByIdAliasPath,
  zendeskResourceIndexPath,
  zendeskRootIndexPath,
  zendeskTicketByAssigneeAliasPath,
  zendeskTicketByCreatorAliasPath,
  zendeskTicketByPriorityAliasPath,
  zendeskTicketByStateAliasPath,
} from '../path-mapper.js';

const WORKSPACE = 'ws_test';

function memoryClient(): AuxiliaryEmitterClient & { files: Map<string, string>; deletes: string[] } {
  const files = new Map<string, string>();
  const deletes: string[] = [];
  return {
    files,
    deletes,
    async writeFile({ path, content }) {
      files.set(path, content);
    },
    async deleteFile({ path }) {
      deletes.push(path);
      files.delete(path);
    },
    async readFile({ path }) {
      const content = files.get(path);
      return content === undefined ? null : { content };
    },
  };
}

function readJson<T = unknown>(client: { files: Map<string, string> }, path: string): T {
  const content = client.files.get(path);
  assert.ok(content, `expected ${path} to exist`);
  return JSON.parse(content) as T;
}

const ticket = (overrides: Record<string, unknown> = {}) => ({
  id: '101',
  subject: 'Delivery rescheduled',
  status: 'open',
  priority: 'high',
  assignee_id: 901,
  requester_id: 902,
  organization_id: 903,
  tags: ['reschedule'],
  updated_at: '2026-12-01T09:30:00Z',
  ...overrides,
});

describe('zendesk path-mapper alias helpers', () => {
  it('round-trips a canonical id through by-id and the grouped aliases', () => {
    for (const [type, dir] of [['ticket', 'tickets'], ['user', 'users'], ['organization', 'organizations']] as const) {
      const alias = zendeskByIdAliasPath(type, '42');
      assert.equal(alias, `/zendesk/${dir}/by-id/42.json`);
      const parsedId = alias.split('/').pop()!.replace(/\.json$/u, '');
      assert.equal(computeZendeskPath(type, parsedId), `/zendesk/${dir}/42.json`);
      assert.equal(zendeskResourceIndexPath(type), `/zendesk/${dir}/_index.json`);
    }
    assert.equal(zendeskRootIndexPath(), '/zendesk/_index.json');
  });

  it('slugifies bucket values the slugifier collapses', () => {
    assert.equal(zendeskTicketByStateAliasPath('On Hold!', '7'), '/zendesk/tickets/by-state/on-hold/7.json');
    assert.equal(zendeskTicketByPriorityAliasPath('URGENT', '7'), '/zendesk/tickets/by-priority/urgent/7.json');
    assert.equal(zendeskTicketByAssigneeAliasPath(901, '7'), '/zendesk/tickets/by-assignee/901/7.json');
    assert.equal(zendeskTicketByCreatorAliasPath('902', '7'), '/zendesk/tickets/by-creator/902/7.json');
  });

  it('rejects inherited object keys instead of emitting /zendesk/undefined paths', () => {
    for (const key of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
      assert.throws(() => zendeskByIdAliasPath(key, '1'), /Unsupported Zendesk object type/u, key);
      assert.throws(() => zendeskResourceIndexPath(key), /Unsupported Zendesk object type/u, key);
      assert.throws(() => computeZendeskPath(key, '1'), /Unsupported Zendesk object type/u, key);
      assert.throws(() => normalizeNangoZendeskModel(key), /Unsupported Zendesk object type/u, key);
    }
  });

  it('falls back to named buckets for empty or missing values', () => {
    assert.equal(zendeskTicketByStateAliasPath(undefined, '7'), '/zendesk/tickets/by-state/unknown/7.json');
    assert.equal(zendeskTicketByStateAliasPath('  ', '7'), '/zendesk/tickets/by-state/unknown/7.json');
    assert.equal(zendeskTicketByAssigneeAliasPath(null, '7'), '/zendesk/tickets/by-assignee/unassigned/7.json');
    assert.equal(zendeskTicketByPriorityAliasPath(null, '7'), '/zendesk/tickets/by-priority/no-priority/7.json');
    assert.equal(zendeskTicketByPriorityAliasPath('***', '7'), '/zendesk/tickets/by-priority/no-priority/7.json');
  });
});

describe('emitZendeskAuxiliaryFiles', () => {
  it('writes the root index, resource indexes and pointer aliases', async () => {
    const client = memoryClient();
    const result = await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket()],
      users: [{ id: '902', name: 'Buyer', email: 'buyer@example.com', role: 'end-user', updated_at: '2026-11-30T00:00:00Z' }],
      organizations: [{ id: 903, name: 'Retailer', domain_names: ['retailer.example'], updated_at: '2026-11-01T00:00:00Z' }],
    });
    assert.deepEqual(result.errors, []);

    const root = readJson<Array<{ id: string; canonicalPath: string }>>(client, '/zendesk/_index.json');
    assert.deepEqual(root.map((row) => row.canonicalPath), [
      '/zendesk/tickets/_index.json',
      '/zendesk/users/_index.json',
      '/zendesk/organizations/_index.json',
    ]);

    const tickets = readJson<Array<Record<string, unknown>>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(tickets, [
      {
        id: '101',
        title: 'Delivery rescheduled',
        updated: '2026-12-01T09:30:00Z',
        canonicalPath: '/zendesk/tickets/101.json',
        status: 'open',
        priority: 'high',
        assignee_id: '901',
        requester_id: '902',
        organization_id: '903',
        tags: ['reschedule'],
      },
    ]);

    const users = readJson<Array<Record<string, unknown>>>(client, '/zendesk/users/_index.json');
    assert.equal(users[0]?.email, 'buyer@example.com');
    assert.equal(users[0]?.canonicalPath, '/zendesk/users/902.json');
    const orgs = readJson<Array<Record<string, unknown>>>(client, '/zendesk/organizations/_index.json');
    assert.equal(orgs[0]?.id, '903', 'numeric ids are stringified');

    const pointer = {
      id: '101',
      canonicalPath: '/zendesk/tickets/101.json',
      title: 'Delivery rescheduled',
      status: 'open',
      priority: 'high',
      assignee_id: '901',
      requester_id: '902',
    };
    for (const alias of [
      '/zendesk/tickets/by-id/101.json',
      '/zendesk/tickets/by-state/open/101.json',
      '/zendesk/tickets/by-assignee/901/101.json',
      '/zendesk/tickets/by-creator/902/101.json',
      '/zendesk/tickets/by-priority/high/101.json',
    ]) {
      assert.deepEqual(readJson(client, alias), pointer, alias);
    }
    assert.equal(client.files.has('/zendesk/users/by-id/902.json'), false, 'users have no by-id alias');
  });

  it('writes no aliases for users or organizations, whose canonical <id>.json is the id lookup', async () => {
    const client = memoryClient();
    const result = await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      users: [{ id: '5', name: 'U' }],
      organizations: [{ id: '21', name: 'Acme' }],
    });
    assert.deepEqual(result.errors, []);
    const written = [...client.files.keys()].sort();
    assert.deepEqual(written, [
      '/zendesk/_index.json',
      '/zendesk/organizations/_index.json',
      '/zendesk/users/_index.json',
    ]);
    assert.equal(
      readJson<Array<{ canonicalPath: string }>>(client, '/zendesk/users/_index.json')[0]?.canonicalPath,
      '/zendesk/users/5.json',
    );
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, users: [{ id: '5', _deleted: true }] });
    assert.deepEqual(readJson(client, '/zendesk/users/_index.json'), []);
  });

  it('gives tickets with colliding subjects distinct, deterministic pointer aliases', async () => {
    const run = async () => {
      const client = memoryClient();
      await emitZendeskAuxiliaryFiles(client, {
        workspaceId: WORKSPACE,
        tickets: [ticket({ id: '1', subject: 'Same' }), ticket({ id: '2', subject: 'Same' })],
      });
      return client;
    };
    const first = await run();
    const second = await run();
    const one = readJson<{ canonicalPath: string }>(first, '/zendesk/tickets/by-state/open/1.json');
    const two = readJson<{ canonicalPath: string }>(first, '/zendesk/tickets/by-state/open/2.json');
    assert.notEqual(one.canonicalPath, two.canonicalPath);
    assert.deepEqual([...first.files.keys()].sort(), [...second.files.keys()].sort());
  });

  it('sorts index rows by updated descending and merges with the existing index', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket({ id: '1', updated_at: '2026-01-01T00:00:00Z' })],
    });
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket({ id: '2', updated_at: '2026-03-01T00:00:00Z' })],
    });
    const rows = readJson<Array<{ id: string }>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(rows.map((row) => row.id), ['2', '1']);
  });

  it('moves aliases when a ticket changes state, assignee, requester or priority', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket({ status: 'solved', assignee_id: null, requester_id: 999, priority: null })],
    });

    for (const stale of [
      '/zendesk/tickets/by-state/open/101.json',
      '/zendesk/tickets/by-assignee/901/101.json',
      '/zendesk/tickets/by-creator/902/101.json',
      '/zendesk/tickets/by-priority/high/101.json',
    ]) {
      assert.equal(client.files.has(stale), false, `expected ${stale} removed`);
    }
    for (const current of [
      '/zendesk/tickets/by-state/solved/101.json',
      '/zendesk/tickets/by-assignee/unassigned/101.json',
      '/zendesk/tickets/by-creator/999/101.json',
      '/zendesk/tickets/by-priority/no-priority/101.json',
      '/zendesk/tickets/by-id/101.json',
    ]) {
      assert.ok(client.files.has(current), `expected ${current}`);
    }
  });

  it('drops the index row and every alias for a deleted record', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket(), ticket({ id: '102' })] });
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [{ id: '101', _nango_metadata: { last_action: 'DELETED' } }],
    });

    const rows = readJson<Array<{ id: string }>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(rows.map((row) => row.id), ['102']);
    const remaining = [...client.files.keys()].filter((path) => path.endsWith('/101.json'));
    assert.deepEqual(remaining, []);
    assert.ok(client.files.has('/zendesk/tickets/by-state/open/102.json'));
  });

  it('only touches index and alias paths, never a canonical record', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket(), { id: '101', _deleted: true }],
      users: [{ id: '5', name: 'U' }],
    });
    for (const path of [...client.files.keys(), ...client.deletes]) {
      assert.match(path, /\/(?:_index\.json|by-[a-z]+\/.+\.json)$/u, path);
    }
  });

  it('reads the provider fields from a webhook envelope', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [{ provider: 'zendesk', objectType: 'ticket', objectId: '55', deleted: false, payload: ticket({ id: 55 }) }],
    });
    assert.ok(client.files.has('/zendesk/tickets/by-id/55.json'));
  });

  it('caps each index at the most recently updated rows', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      maxIndexRows: 2,
      tickets: [
        ticket({ id: '1', updated_at: '2026-01-01T00:00:00Z' }),
        ticket({ id: '2', updated_at: '2026-02-01T00:00:00Z' }),
        ticket({ id: '3', updated_at: '2026-03-01T00:00:00Z' }),
      ],
    });
    const rows = readJson<Array<{ id: string }>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(rows.map((row) => row.id), ['3', '2']);
    assert.ok(client.files.has('/zendesk/tickets/by-id/1.json'), 'capped records keep their aliases');
    assert.equal(ZENDESK_INDEX_MAX_ROWS, 5000);
  });

  it('removes stale aliases for a record past the index cap using its by-id pointer', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      maxIndexRows: 1,
      tickets: [
        ticket({ id: '1', updated_at: '2026-01-01T00:00:00Z' }),
        ticket({ id: '2', updated_at: '2026-02-01T00:00:00Z' }),
      ],
    });
    // Ticket 1 is no longer in the index; it moves to solved with an older updated_at.
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      maxIndexRows: 1,
      tickets: [ticket({ id: '1', status: 'solved', updated_at: '2026-01-02T00:00:00Z' })],
    });
    assert.equal(client.files.has('/zendesk/tickets/by-state/open/1.json'), false);
    assert.ok(client.files.has('/zendesk/tickets/by-state/solved/1.json'));

    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      maxIndexRows: 1,
      tickets: [{ id: '1', _deleted: true }],
    });
    assert.deepEqual([...client.files.keys()].filter((path) => path.endsWith('/1.json')), []);
  });

  it('leaves a ticket past the index cap untouched when its by-id pointer cannot be read, then cleans up on retry', async () => {
    const client = memoryClient();
    const pastCap = () =>
      emitZendeskAuxiliaryFiles(client, {
        workspaceId: WORKSPACE,
        maxIndexRows: 1,
        tickets: [ticket({ id: '1', status: 'solved', updated_at: '2026-01-02T00:00:00Z' })],
      });
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      maxIndexRows: 1,
      tickets: [
        ticket({ id: '1', updated_at: '2026-01-01T00:00:00Z' }),
        ticket({ id: '2', updated_at: '2026-02-01T00:00:00Z' }),
      ],
    });
    const pointerBefore = client.files.get('/zendesk/tickets/by-id/1.json');
    const read = client.readFile!.bind(client);
    client.readFile = async (input) => {
      if (input.path === '/zendesk/tickets/by-id/1.json') throw Object.assign(new Error('upstream 503'), { status: 503 });
      return read(input);
    };
    const failed = await pastCap();
    assert.ok(failed.errors.some((error) => error.path === '/zendesk/tickets/by-id/1.json'));
    assert.equal(client.files.get('/zendesk/tickets/by-id/1.json'), pointerBefore, 'pointer keeps the old keys');
    assert.ok(client.files.has('/zendesk/tickets/by-state/open/1.json'), 'old alias not yet cleaned');

    client.readFile = read;
    await pastCap();
    assert.equal(client.files.has('/zendesk/tickets/by-state/open/1.json'), false, 'retry removes the old alias');
    assert.ok(client.files.has('/zendesk/tickets/by-state/solved/1.json'));
  });

  it('keeps the old keys when a stale alias cannot be deleted, so the next sync retries the cleanup', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    const del = client.deleteFile!.bind(client);
    client.deleteFile = async (input) => {
      if (input.path === '/zendesk/tickets/by-state/open/101.json') throw new Error('upstream 503');
      return del(input);
    };
    const solved = () => emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket({ status: 'solved' })] });
    const failed = await solved();
    assert.ok(failed.errors.some((error) => error.path === '/zendesk/tickets/by-state/open/101.json'));
    const rows = readJson<Array<{ id: string; status?: string }>>(client, '/zendesk/tickets/_index.json');
    assert.equal(rows.find((row) => row.id === '101')?.status, 'open', 'index row keeps the old state');
    assert.equal(readJson<{ status?: string }>(client, '/zendesk/tickets/by-id/101.json').status, 'open', 'pointer keeps the old state');

    client.deleteFile = del;
    await solved();
    assert.equal(client.files.has('/zendesk/tickets/by-state/open/101.json'), false, 'retry removes the old alias');
    assert.equal(readJson<{ status?: string }>(client, '/zendesk/tickets/by-id/101.json').status, 'solved');
  });

  it('keeps the by-id pointer of a deleted ticket until its grouped aliases are gone', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    const del = client.deleteFile!.bind(client);
    client.deleteFile = async (input) => {
      if (input.path === '/zendesk/tickets/by-priority/high/101.json') throw new Error('upstream 503');
      return del(input);
    };
    const remove = () =>
      emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [{ id: '101', _deleted: true }] });
    await remove();
    assert.ok(client.files.has('/zendesk/tickets/by-id/101.json'), 'pointer kept for the retry');
    const rows = readJson<Array<{ id: string }>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(rows, [], 'deleted ticket leaves the index');

    client.deleteFile = del;
    await remove();
    assert.deepEqual([...client.files.keys()].filter((path) => path.endsWith('/101.json')), []);
  });

  it('replaces a malformed by-id pointer instead of stalling the ticket', async () => {
    const client = memoryClient();
    client.files.set('/zendesk/tickets/by-id/101.json', '{not json');
    const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    assert.deepEqual(result.errors, []);
    assert.equal(readJson<{ id: string }>(client, '/zendesk/tickets/by-id/101.json').id, '101');
  });

  it('keeps the stored index when it cannot be read (non-404), instead of overwriting it with the batch', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket({ id: '1' }), ticket({ id: '2' })] });
    const before = client.files.get('/zendesk/tickets/_index.json');
    const read = client.readFile!.bind(client);
    client.readFile = async (input) => {
      if (input.path === '/zendesk/tickets/_index.json') throw Object.assign(new Error('upstream 503'), { status: 503 });
      return read(input);
    };
    const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket({ id: '3' })] });
    assert.equal(client.files.get('/zendesk/tickets/_index.json'), before, 'index left as it was');
    assert.ok(result.errors.some((error) => error.path === '/zendesk/tickets/_index.json'));
    assert.ok(client.files.has('/zendesk/tickets/by-id/3.json'), 'aliases for the batch are still written');

    client.readFile = read;
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket({ id: '3' })] });
    const rows = readJson<Array<{ id: string }>>(client, '/zendesk/tickets/_index.json');
    assert.deepEqual(rows.map((row) => row.id).sort(), ['1', '2', '3'], 'the next successful page restores the row');
  });

  it('does not overwrite an index when the client cannot read it', async () => {
    const client = memoryClient();
    client.files.set('/zendesk/tickets/_index.json', '[]\n');
    delete (client as Partial<AuxiliaryEmitterClient>).readFile;
    const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    assert.equal(client.files.get('/zendesk/tickets/_index.json'), '[]\n');
    assert.ok(result.errors.some((error) => /readFile not supported/u.test(error.error)));
  });

  it('root index links only to indexes that exist, and grows as collections sync', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    let root = readJson<Array<{ id: string; canonicalPath: string }>>(client, '/zendesk/_index.json');
    assert.deepEqual(root.map((row) => row.id), ['tickets']);
    for (const { canonicalPath } of root) {
      assert.ok(client.files.has(canonicalPath), `root links to ${canonicalPath}`);
    }
    assert.equal(client.files.has('/zendesk/users/_index.json'), false, 'no empty index is written');

    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, organizations: [{ id: '21', name: 'Acme' }] });
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, users: [{ id: '5', name: 'U' }] });
    root = readJson<Array<{ id: string; canonicalPath: string }>>(client, '/zendesk/_index.json');
    assert.deepEqual(root.map((row) => row.id), ['tickets', 'users', 'organizations']);
    for (const { canonicalPath } of root) {
      assert.ok(client.files.has(canonicalPath), `root links to ${canonicalPath}`);
    }
  });

  it('never writes a collection index that is absent from the batch, so overlapping syncs cannot erase it', async () => {
    const client = memoryClient();
    const read = client.readFile!.bind(client);
    const writes: string[] = [];
    const write = client.writeFile.bind(client);
    // A users sync creates the users index right after this ticket-only call
    // would have seen it as missing.
    client.readFile = async (input) => {
      const result = await read(input);
      if (input.path === '/zendesk/users/_index.json') {
        client.files.set('/zendesk/users/_index.json', '[{"id":"5","title":"U","updated":"2026-01-01T00:00:00Z","canonicalPath":"/zendesk/users/5.json"}]\n');
      }
      return result;
    };
    client.writeFile = async (input) => {
      writes.push(input.path);
      return write(input);
    };
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    // If the call never looked at the users index, the concurrent writer lands now.
    if (!client.files.has('/zendesk/users/_index.json')) {
      client.files.set('/zendesk/users/_index.json', '[{"id":"5","title":"U","updated":"2026-01-01T00:00:00Z","canonicalPath":"/zendesk/users/5.json"}]\n');
    }
    assert.equal(writes.includes('/zendesk/users/_index.json'), false);
    const users = readJson<Array<{ id: string }>>(client, '/zendesk/users/_index.json');
    assert.deepEqual(users.map((row) => row.id), ['5']);
  });

  it('does not list a collection in the root index when its own index is unreadable', async () => {
    const client = memoryClient();
    client.files.set('/zendesk/tickets/_index.json', '{"not":"an array"}');
    const result = await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [ticket()],
      users: [{ id: '5', name: 'U' }],
    });
    const root = readJson<Array<{ id: string }>>(client, '/zendesk/_index.json');
    assert.deepEqual(root.map((row) => row.id), ['users']);
    assert.ok(result.errors.some((error) => error.path === '/zendesk/tickets/_index.json'));
  });

  it('keeps a root row, over an empty index, after the last record in a collection is deleted', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, users: [{ id: '5', name: 'U' }] });
    await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, users: [{ id: '5', _deleted: true }] });
    const root = readJson<Array<{ id: string; canonicalPath: string }>>(client, '/zendesk/_index.json');
    assert.deepEqual(root.map((row) => row.id), ['users']);
    assert.deepEqual(readJson(client, '/zendesk/users/_index.json'), []);
  });

  it('leaves the root index alone when it cannot be read', async () => {
    const client = memoryClient();
    client.files.set('/zendesk/_index.json', '{"not":"an array"}');
    const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    assert.equal(client.files.get('/zendesk/_index.json'), '{"not":"an array"}');
    assert.ok(result.errors.some((error) => error.path === '/zendesk/_index.json'));
  });

  it('reads nested requester, assignee, organization and group references', async () => {
    const client = memoryClient();
    await emitZendeskAuxiliaryFiles(client, {
      workspaceId: WORKSPACE,
      tickets: [
        {
          provider: 'zendesk',
          objectType: 'ticket',
          objectId: '77',
          payload: {
            id: 77,
            subject: 'Nested',
            status: 'open',
            requester: { id: 902, email: 'buyer@example.com' },
            assignee: { id: '901' },
            organization: { id: 903 },
            group: { id: 904 },
          },
        },
      ],
      users: [{ id: '902', name: 'Buyer', organization: { id: 903 } }],
    });
    assert.ok(client.files.has('/zendesk/tickets/by-creator/902/77.json'));
    assert.ok(client.files.has('/zendesk/tickets/by-assignee/901/77.json'));
    const [row] = readJson<Array<Record<string, unknown>>>(client, '/zendesk/tickets/_index.json');
    assert.equal(row?.organization_id, '903');
    assert.equal(row?.group_id, '904');
    const [user] = readJson<Array<Record<string, unknown>>>(client, '/zendesk/users/_index.json');
    assert.equal(user?.organization_id, '903');
  });

  it('reports write failures without throwing', async () => {
    const client = memoryClient();
    client.writeFile = async ({ path }) => {
      if (path.includes('by-state')) throw Object.assign(new Error('boom'), { status: 500 });
    };
    const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, tickets: [ticket()] });
    assert.deepEqual(result.errors.map((error) => error.path), ['/zendesk/tickets/by-state/open/101.json']);
  });
});


describe('Zendesk named connection isolation', () => {
  for (const changed of [undefined, 'internal', 'another'] as const) {
    for (const operation of ['resync', 'delete'] as const) {
      it(`keeps the other account _index.json and by-* aliases unchanged after ${changed ?? 'default'} ${operation} of the same ticket id`, async () => {
        const client = memoryClient();
        const scopes = [undefined, 'internal', 'another'] as const;
        for (const connectionNamespace of scopes) {
          const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, connectionNamespace, tickets: [ticket({ id: '42', subject: connectionNamespace ?? 'default' })] });
          assert.deepEqual(result.errors, []);
        }
        const rootFor = (scope: string | undefined) => scope ? `/zendesk/connections/${scope}` : '/zendesk';
        const snapshots = scopes.filter((scope) => scope !== changed).map((scope) => {
          const root = rootFor(scope);
          const paths = [root + '/_index.json', root + '/tickets/_index.json', root + '/tickets/by-id/42.json', root + '/tickets/by-state/open/42.json', root + '/tickets/by-assignee/901/42.json', root + '/tickets/by-creator/902/42.json', root + '/tickets/by-priority/high/42.json'];
          return paths.map((path) => [path, client.files.get(path)] as const);
        }).flat();
        assert.ok(snapshots.every(([, content]) => content !== undefined));
        const root = rootFor(changed);
        const rows = readJson<Array<{ canonicalPath: string }>>(client, root + '/tickets/_index.json');
        assert.equal(rows[0]?.canonicalPath, root + '/tickets/42.json');
        assert.equal(readJson<{ canonicalPath: string }>(client, root + '/tickets/by-id/42.json').canonicalPath, root + '/tickets/42.json');
        const result = await emitZendeskAuxiliaryFiles(client, { workspaceId: WORKSPACE, connectionNamespace: changed, tickets: [operation === 'delete' ? { id: '42', _deleted: true } : ticket({ id: '42', status: 'solved', assignee_id: 777, priority: 'low', requester_id: 778 })] });
        assert.deepEqual(result.errors, []);
        for (const [path, content] of snapshots) assert.equal(client.files.get(path), content, path);
        assert.equal(client.files.has(root + '/tickets/by-state/open/42.json'), false);
        if (operation === 'delete') {
          assert.deepEqual(readJson(client, root + '/tickets/_index.json'), []);
          assert.equal(client.files.has(root + '/tickets/by-id/42.json'), false);
        } else {
          assert.equal(client.files.has(root + '/tickets/by-state/solved/42.json'), true);
        }
      });
    }
  }
});
