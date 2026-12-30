import assert from 'node:assert/strict';
import test from 'node:test';

import { extractOpenApiContract } from './extract-openapi-contract.mjs';

const document = {
  openapi: '3.0.3',
  info: { title: 'Example', version: '1' },
  paths: {
    '/widgets': {
      get: { operationId: 'widgets/list', responses: { 200: { $ref: '#/components/responses/widgets' } } },
      post: {
        operationId: 'widgets/create',
        summary: 'Create a widget',
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/widget' } } } },
        responses: { 201: { $ref: '#/components/responses/widgets' } },
      },
    },
  },
  components: {
    responses: { widgets: { description: 'Not a request contract' } },
    schemas: {
      widget: { properties: { owner: { $ref: '#/components/schemas/owner' } } },
      owner: { properties: { manager: { $ref: '#/components/schemas/owner' } } },
      unused: { type: 'string' },
    },
  },
};

test('keeps only the listed request contracts and what they reference', () => {
  const source = { url: 'https://example.com/openapi.yaml', sha256: 'abc' };
  assert.deepEqual(extractOpenApiContract(document, ['widgets/create'], source), {
    openapi: '3.0.3',
    info: document.info,
    'x-relayfile-source': source,
    paths: {
      '/widgets': {
        post: {
          summary: 'Create a widget',
          operationId: 'widgets/create',
          requestBody: document.paths['/widgets'].post.requestBody,
        },
      },
    },
    components: { schemas: { widget: document.components.schemas.widget, owner: document.components.schemas.owner } },
  });
});

test('rejects an operation the description does not define', () => {
  assert.throws(() => extractOpenApiContract(document, ['widgets/delete'], {}), /widgets\/delete/);
});
