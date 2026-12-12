import assert from 'node:assert/strict';
import test from 'node:test';

import { classifyWrite } from '@relayfile/adapter-core';

import { resources } from '../resources.js';
import { resolveDeleteRequest, resolveWritebackRequest } from '../writeback.js';

test('zendesk resources declare the operations the writeback resolver implements', () => {
  assert.deepEqual(
    Object.fromEntries(resources.map((resource) => [resource.name, resource.operations])),
    {
      comments: ['create'],
      tickets: ['create', 'update'],
      users: ['create', 'update'],
    },
  );
});

test('zendesk ticket comments only route creates', () => {
  assert.equal(
    resolveWritebackRequest('/zendesk/tickets/123/comments/reply.json', '{"body":"Thanks!"}').action,
    'add_ticket_comment',
  );
  assert.equal(classifyWrite('/zendesk/tickets/123/comments/456.json', resources), null);
  assert.equal(classifyWrite('/zendesk/tickets/123/comments/456.json', resources, { fsEvent: 'delete' }), null);
  assert.throws(
    () => resolveWritebackRequest('/zendesk/tickets/123/comments/456.json', '{"body":"Edited"}'),
    /No Zendesk writeback rule matched/,
  );
  assert.throws(
    () => resolveDeleteRequest('/zendesk/tickets/123/comments/456.json'),
    /No Zendesk delete writeback rule matched/,
  );
});

test('zendesk tickets and users route create and update', () => {
  assert.equal(resolveWritebackRequest('/zendesk/tickets/draft.json', '{"subject":"New"}').action, 'create_ticket');
  assert.equal(resolveWritebackRequest('/zendesk/tickets/123.json', '{"subject":"Renamed"}').action, 'update_ticket');
  assert.equal(resolveWritebackRequest('/zendesk/users/draft.json', '{"name":"Ada"}').action, 'create_user');
  assert.equal(resolveWritebackRequest('/zendesk/users/42.json', '{"name":"Ada L."}').action, 'update_user');
});

test('zendesk deletes are disabled so removing a mirrored file never deletes a customer record', () => {
  for (const path of ['/zendesk/tickets/123.json', '/zendesk/users/42.json', '/zendesk/organizations/7.json']) {
    assert.throws(() => resolveDeleteRequest(path), /Zendesk delete writeback is disabled/, path);
  }
  assert.equal(classifyWrite('/zendesk/tickets/123.json', resources, { fsEvent: 'delete' }), null);
  assert.equal(classifyWrite('/zendesk/users/42.json', resources, { fsEvent: 'delete' }), null);
});

test('zendesk ticket create forwards an inline requester, email CCs and a public first comment', () => {
  const request = resolveWritebackRequest(
    '/zendesk/tickets/reschedule acme order 1001.json',
    JSON.stringify({
      subject: 'Order 1001 delivery rescheduled',
      requester: { email: 'ops@acme.example', name: 'Acme Ops', locale_id: 1 },
      email_ccs: [{ user_email: 'buyer@retail.example', user_name: 'Retail Buyer' }],
      comment: { body: 'Order 1001 moves from Dec 11 to Dec 12.', public: true },
      tags: ['delivery-reschedule'],
    }),
  );
  assert.equal(request.action, 'create_ticket');
  assert.equal(request.method, 'POST');
  assert.equal(request.endpoint, '/api/v2/tickets.json');
  assert.deepEqual(request.body, {
    ticket: {
      subject: 'Order 1001 delivery rescheduled',
      requester: { email: 'ops@acme.example', name: 'Acme Ops', locale_id: 1 },
      email_ccs: [{ user_email: 'buyer@retail.example', user_name: 'Retail Buyer' }],
      comment: { body: 'Order 1001 moves from Dec 11 to Dec 12.', public: true },
      tags: ['delivery-reschedule'],
    },
  });
});

test('zendesk ticket comment can be posted as an internal note', () => {
  const request = resolveWritebackRequest(
    '/zendesk/tickets/123/comments/draft note.json',
    JSON.stringify({ body: 'Draft for review before sending.', public: false }),
  );
  assert.equal(request.action, 'add_ticket_comment');
  assert.deepEqual(request.body, {
    ticket: { comment: { body: 'Draft for review before sending.', public: false } },
  });
});

test('zendesk ticket update forwards an inline requester with locale and email CCs', () => {
  const request = resolveWritebackRequest(
    '/zendesk/tickets/123.json',
    JSON.stringify({
      requester: { email: 'ops@acme.example', name: 'Acme Ops', locale_id: 1176 },
      email_ccs: [{ user_id: 42 }, { user_email: 'old@retail.example', action: 'delete' }],
      comment: { body: 'Updated delivery date.', public: true },
    }),
  );
  assert.equal(request.action, 'update_ticket');
  assert.equal(request.endpoint, '/api/v2/tickets/123.json');
  assert.deepEqual(request.body, {
    ticket: {
      requester: { email: 'ops@acme.example', name: 'Acme Ops', locale_id: 1176 },
      email_ccs: [{ user_id: 42 }, { user_email: 'old@retail.example', action: 'delete' }],
      comment: { body: 'Updated delivery date.', public: true },
    },
  });
});

test('zendesk ticket update drops the synced read-only requester reference', () => {
  const request = resolveWritebackRequest(
    '/zendesk/tickets/123.json',
    JSON.stringify({ status: 'pending', requester: { id: 9, name: 'Acme Ops', email: 'ops@acme.example' } }),
  );
  assert.deepEqual(request.body, { ticket: { status: 'pending' } });
  assert.deepEqual(
    resolveWritebackRequest('/zendesk/tickets/123.json', JSON.stringify({ status: 'open', requester: null })).body,
    { ticket: { status: 'open' } },
  );
});

test('zendesk ticket writeback rejects malformed requesters, CCs and comments', () => {
  const create = (ticket: Record<string, unknown>) => () =>
    resolveWritebackRequest('/zendesk/tickets/draft.json', JSON.stringify({ subject: 'Reschedule', ...ticket }));
  assert.throws(create({ requester: 'ops@acme.example' }), /requester` must be an object/);
  assert.throws(create({ requester: { email: 'ops@acme.example' } }), /requires a non-empty `email` and `name`/);
  assert.throws(create({ requester: { id: 9, email: 'ops@acme.example', name: 'Ops' } }), /does not accept `id`/);
  assert.throws(create({ email_ccs: { user_email: 'a@b.example' } }), /must be an array/);
  assert.throws(create({ email_ccs: [{ user_name: 'Buyer' }] }), /requires `user_email` or `user_id`/);
  assert.throws(create({ email_ccs: [{ user_email: 'a@b.example', action: 'add' }] }), /must be `put` or `delete`/);
  assert.throws(create({ comment: { public: true } }), /requires a non-empty `body` or `html_body`/);
  assert.throws(
    create({ email_ccs: [{ user_email: 'a@b.example' }], comment: { body: 'Note', public: false } }),
    /internal note/,
  );
});

test('zendesk ticket schema lets synced requester references pass file-native validation', async () => {
  const { readFile } = await import('node:fs/promises');
  const { validatePayload } = await import('@relayfile/adapter-core');
  const schema = JSON.parse(
    await readFile(new URL('../../discovery/zendesk/tickets/.schema.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(
    validatePayload({ status: 'pending', requester: { id: 9, name: 'Acme Ops', email: null } }, schema, 'patch'),
    { ok: true },
  );
  assert.deepEqual(validatePayload({ status: 'open', requester: null }, schema, 'patch'), { ok: true });
  assert.deepEqual(
    validatePayload(
      { subject: 'Reschedule', requester: { email: 'ops@acme.example', name: 'Acme Ops', locale_id: 1 } },
      schema,
      'create',
    ),
    { ok: true },
  );
});

test('zendesk writebacks accept and never forward a Relayflows idempotencyKey', async () => {
  const { readFile } = await import('node:fs/promises');
  const { validatePayload } = await import('@relayfile/adapter-core');
  const load = async (rel: string) =>
    JSON.parse(await readFile(new URL(`../../discovery/zendesk/${rel}`, import.meta.url), 'utf8'));
  const ticket = {
    subject: 'Reschedule',
    requester: { email: 'ops@acme.example', name: 'Acme Ops' },
    comment: { body: 'New date.', public: true },
    idempotencyKey: 'run-1:step-1',
  };
  assert.deepEqual(validatePayload(ticket, await load('tickets/.schema.json'), 'create'), { ok: true });
  const comment = { body: 'New date.', public: true, idempotencyKey: 'run-1:step-2' };
  assert.deepEqual(validatePayload(comment, await load('tickets/{ticketId}/comments/.schema.json'), 'create'), { ok: true });

  const created = resolveWritebackRequest('/zendesk/tickets/draft-abc.json', JSON.stringify(ticket));
  assert.equal(JSON.stringify(created.body).includes('idempotencyKey'), false);
  assert.equal(created.idempotencyKey, 'run-1:step-1');
  const replied = resolveWritebackRequest('/zendesk/tickets/123/comments/draft-def.json', JSON.stringify(comment));
  assert.equal(JSON.stringify(replied.body).includes('idempotencyKey'), false);
  assert.equal(replied.idempotencyKey, 'run-1:step-2');
  const updated = resolveWritebackRequest('/zendesk/tickets/123.json', JSON.stringify({ status: 'pending', idempotencyKey: 'run-1:step-3' }));
  assert.deepEqual(updated.body, { ticket: { status: 'pending' } });
  assert.equal(updated.idempotencyKey, 'run-1:step-3');
  assert.equal('idempotencyKey' in resolveWritebackRequest('/zendesk/tickets/draft-ghi.json', '{"subject":"No key"}'), false);
});
