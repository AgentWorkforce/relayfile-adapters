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
      tickets: ['create', 'update', 'delete'],
      users: ['create', 'update', 'delete'],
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

test('zendesk tickets and users still route create, update, and delete', () => {
  assert.equal(resolveWritebackRequest('/zendesk/tickets/draft.json', '{"subject":"New"}').action, 'create_ticket');
  assert.equal(resolveWritebackRequest('/zendesk/tickets/123.json', '{"subject":"Renamed"}').action, 'update_ticket');
  assert.equal(resolveDeleteRequest('/zendesk/tickets/123.json').action, 'delete_ticket');
  assert.equal(resolveWritebackRequest('/zendesk/users/draft.json', '{"name":"Ada"}').action, 'create_user');
  assert.equal(resolveWritebackRequest('/zendesk/users/42.json', '{"name":"Ada L."}').action, 'update_user');
  assert.equal(resolveDeleteRequest('/zendesk/users/42.json').action, 'delete_user');
});

test('zendesk ticket create forwards an inline requester, email CCs and a public first comment', () => {
  const request = resolveWritebackRequest(
    '/zendesk/tickets/reschedule acme order 1001.json',
    JSON.stringify({
      subject: 'Order 1001 delivery rescheduled',
      requester: { email: 'ops@acme.example', name: 'Acme Ops' },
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
      requester: { email: 'ops@acme.example', name: 'Acme Ops' },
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
