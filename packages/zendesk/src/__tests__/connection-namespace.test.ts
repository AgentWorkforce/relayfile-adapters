import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namespaceZendeskPath, parseZendeskConnectionPath } from '../path-mapper.js';

test('connection paths round trip reserved resource names and unsafe connection ids without sharing the default index', () => {
  for (const id of ['tickets', '_index.json', 'a/b', '%2F', 'space account', ' internal ', 'internal']) {
    for (const path of ['/zendesk', '/zendesk/_index.json', '/zendesk/tickets/42.json']) {
      const physical = namespaceZendeskPath(path, id);
      assert.notEqual(physical, path);
      assert.equal(namespaceZendeskPath(physical, id), physical);
      assert.deepEqual(parseZendeskConnectionPath(physical), { path, connectionId: id });
    }
  }
  assert.equal(namespaceZendeskPath('/zendesk/tickets/42.json'), '/zendesk/tickets/42.json');
  assert.equal(namespaceZendeskPath('/other/file.json', 'internal'), '/other/file.json');
  assert.throws(() => namespaceZendeskPath('/zendesk', '  '));
});


test('named writeback parsing returns the path connection instead of silently targeting default', async () => {
  const { resolveWritebackRequest } = await import('../writeback.js');
  const request = resolveWritebackRequest('/zendesk/connections/internal%2Fsupport/tickets/42.json', JSON.stringify({ status: 'solved' }));
  assert.equal(request.connectionId, 'internal/support');
  assert.equal(request.endpoint, '/api/v2/tickets/42.json');
  assert.equal(resolveWritebackRequest('/zendesk/tickets/42.json', JSON.stringify({ status: 'solved' })).connectionId, undefined);
});


test('shared runtime admits named ticket edits, user edits and comment drafts and dispatches the path connection', async () => {
  const { executeFileNativeWriteback } = await import('@relayfile/adapter-core');
  const { resources } = await import('../resources.js');
  const { resolveWritebackRequest } = await import('../writeback.js');
  for (const [path, payload] of [
    ['/zendesk/connections/internal/tickets/42.json', { status: 'solved' }],
    ['/zendesk/connections/internal/users/42.json', { name: 'Ada' }],
    ['/zendesk/connections/internal/tickets/42/comments/reply.json', { body: 'Resolved' }],
  ] as const) {
    let dispatched: unknown;
    const result = await executeFileNativeWriteback({ path, content: JSON.stringify(payload), resources,
      loadSchema: async () => ({ type: 'object', properties: {}, additionalProperties: true }),
      resolveWritebackRequest: (path, content) => ({ ...resolveWritebackRequest(path, content) }),
      applyWriteback: async (request) => { dispatched = request; return {}; },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal((dispatched as { connectionId: string }).connectionId, 'internal');
  }
});

test('named auxiliary failures report the physical failed mount', async () => {
  const { emitZendeskAuxiliaryFiles } = await import('../emit-auxiliary-files.js');
  const result = await emitZendeskAuxiliaryFiles({ async readFile() { return null; }, async writeFile() { throw new Error('write failed'); } }, { workspaceId: 'workspace', connectionNamespace: 'internal', tickets: [{ id: '42', status: 'open' }] });
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.every((error) => error.path.startsWith('/zendesk/connections/internal/')));
});

test('named adapter ingest failures retain the physical record path', async () => {
  const { ZendeskAdapter } = await import('../index.js');
  const adapter = new ZendeskAdapter({ async writeFile() { throw new Error('write failed'); } }, {} as never, { connectionNamespace: 'internal' });
  const result = await adapter.ingestWebhook('workspace', { provider: 'zendesk', eventType: 'ticket.updated', objectType: 'ticket', objectId: '42', payload: { id: '42' } });
  assert.deepEqual(result.paths, ['/zendesk/connections/internal/tickets/42.json']);
  assert.equal(result.errors[0]?.path, '/zendesk/connections/internal/tickets/42.json');
});

test('digests identify resources independently of resource-named connections', async () => {
  const { digest } = await import('../digest.js');
  const section = await digest({ provider: 'zendesk', window: { from: '2026-12-15T00:00:00Z', to: '2026-12-16T00:00:00Z' }, async changeEvents() { return [
    { id: 'a', action: 'file.created', timestamp: '2026-12-15T08:00:00Z', canonicalPath: '/zendesk/connections/tickets/users/5.json' },
    { id: 'b', action: 'file.created', timestamp: '2026-12-15T08:00:01Z', canonicalPath: '/zendesk/connections/users/organizations/6.json' },
  ]; } });
  assert.ok(section?.bullets.some((bullet) => bullet.text.includes('user 5')));
  assert.ok(section?.bullets.some((bullet) => bullet.text.includes('organization 6')));
});


test('whitespace-distinct connection ids keep separate index and alias files', async () => {
  const { emitZendeskAuxiliaryFiles } = await import('../emit-auxiliary-files.js');
  const files = new Map<string, string>();
  const client = { async readFile({ path }: { path: string }) { const content = files.get(path); return content ? { content } : null; }, async writeFile({ path, content }: { path: string; content: string }) { files.set(path, content); }, async deleteFile({ path }: { path: string }) { files.delete(path); } };
  for (const connectionNamespace of ['internal', ' internal ']) await emitZendeskAuxiliaryFiles(client, { workspaceId: 'workspace', connectionNamespace, tickets: [{ id: '42', status: 'open' }] });
  const snapshot = new Map([...files].filter(([path]) => path.startsWith('/zendesk/connections/internal/')));
  assert.ok(snapshot.size > 0);
  assert.ok(files.has('/zendesk/connections/%20internal%20/tickets/_index.json'));
  await emitZendeskAuxiliaryFiles(client, { workspaceId: 'workspace', connectionNamespace: ' internal ', tickets: [{ id: '42', _deleted: true }] });
  for (const [path, content] of snapshot) assert.equal(files.get(path), content);
});
