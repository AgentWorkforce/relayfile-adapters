import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namespaceZendeskPath, parseZendeskConnectionPath } from '../path-mapper.js';

test('connection paths round trip reserved resource names and unsafe connection ids without sharing the default index', () => {
  for (const id of ['tickets', '_index.json', 'a/b', '%2F', 'space account']) {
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
