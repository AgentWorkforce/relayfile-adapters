import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { adapters } from './writeback-discovery-data.mjs';
import { loadWritebackContracts } from './writeback-contracts.mjs';
import {
  escapeMarkdownTableCell,
  fullRecordSchema,
  generatedPathspecs,
  manualResourcesTsDrift,
  normalizeLayoutManifest,
  normalizeWritebackDiscoveryAdapter,
  normalizeWritebackDiscoveryData,
  orphanedGeneratedFiles,
} from './writeback-discovery-normalizer.mjs';

test('loads GitHub writeback operations from a local OpenAPI contract', () => {
  const contracts = loadWritebackContracts();
  const github = contracts.get('github');

  assert.ok(github);
  assert.deepEqual([...github.operations.keys()], ['issues/create', 'issues/create-comment', 'pulls/create-review', 'pulls/merge', 'pulls/create-reply-for-review-comment']);
  assert.equal(github.operations.get('issues/create').requestSchema.required[0], 'title');
  assert.deepEqual(github.operations.get('pulls/create-review').requestSchema.properties.event.enum, ['APPROVE', 'REQUEST_CHANGES', 'COMMENT']);
});

test('loads OpenAPI YAML request schemas with refs, JSON media types, and examples', () => {
  const contractRoot = mkdtempSync(join(tmpdir(), 'writeback-contracts-'));
  const providerRoot = join(contractRoot, 'example');
  mkdirSync(providerRoot, { recursive: true });
  writeFileSync(join(providerRoot, 'shared.yaml'), [
    'components:',
    '  schemas:',
    '    WidgetBase:',
    '      type: object',
    '      required: [name]',
    '      properties:',
    '        name:',
    '          type: string',
    '          description: Widget name.',
    '        status:',
    '          type: string',
    '          enum: [open, closed]',
    '          description: Widget status.',
    '',
  ].join('\n'));
  writeFileSync(join(providerRoot, 'widgets.openapi.yaml'), [
    'openapi: 3.1.0',
    'info:',
    '  title: Example API',
    '  version: "1.0"',
    'paths:',
    '  /widgets:',
    '    post:',
    '      operationId: widgets/create',
    '      summary: Create widget',
    '      requestBody:',
    '        content:',
    '          application/vnd.api+json:',
    '            examples:',
    '              minimal:',
    '                value:',
    '                  name: Demo',
    '                  status: open',
    '            schema:',
    '              allOf:',
    '                - $ref: "./shared.yaml#/components/schemas/WidgetBase"',
    '                - type: object',
    '                  properties:',
    '                    priority:',
    '                      type: integer',
    '                      description: Widget priority.',
    '',
  ].join('\n'));

  const operation = loadWritebackContracts(contractRoot).get('example').operations.get('widgets/create');

  assert.deepEqual(operation.requestSchema.required, ['name']);
  assert.equal(operation.requestSchema.properties.name.description, 'Widget name.');
  assert.deepEqual(operation.requestSchema.properties.status.enum, ['open', 'closed']);
  assert.equal(operation.requestSchema.properties.priority.description, 'Widget priority.');
  assert.deepEqual(operation.example, { name: 'Demo', status: 'open' });
});

test('loads JSON Schema contracts with descriptions, enum values, required fields, and examples', () => {
  const contractRoot = mkdtempSync(join(tmpdir(), 'writeback-contracts-'));
  const providerRoot = join(contractRoot, 'json-provider');
  mkdirSync(providerRoot, { recursive: true });
  writeFileSync(join(providerRoot, 'task.schema.json'), JSON.stringify({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'tasks/create',
    title: 'Create Task',
    description: 'Creates a task from a JSON Schema contract.',
    type: 'object',
    required: ['name', 'state'],
    properties: {
      name: {
        type: 'string',
        description: 'Task name.',
      },
      state: {
        type: 'string',
        enum: ['todo', 'done'],
        description: 'Task state.',
      },
    },
    example: {
      name: 'Demo task',
      state: 'todo',
    },
  }, null, 2));

  const operation = loadWritebackContracts(contractRoot).get('json-provider').operations.get('tasks/create');

  assert.equal(operation.sourceKind, 'json-schema');
  assert.deepEqual(operation.requestSchema.required, ['name', 'state']);
  assert.deepEqual(operation.requestSchema.properties.state.enum, ['todo', 'done']);
  assert.deepEqual(operation.example, { name: 'Demo task', state: 'todo' });
});

test('normalizes endpoints with schemas loaded from integration contracts', () => {
  const github = adapters.find((adapter) => adapter.slug === 'github');
  assert.ok(github);

  const normalized = normalizeWritebackDiscoveryAdapter(github);
  const issueEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/issues/new.json');
  const reviewEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/reviews/new.json');

  assert.deepEqual(issueEndpoint.schema.required, ['title']);
  assert.equal(issueEndpoint.schema.properties.body.description, 'The contents of the issue.');
  assert.deepEqual(issueEndpoint.example, { title: 'Replace example issue title', body: 'Replace example issue body.', labels: ['triage'] });
  assert.deepEqual(reviewEndpoint.schema.required, ['event', 'body', 'comments']);
  assert.deepEqual(reviewEndpoint.schema.properties.event.enum, ['APPROVE', 'REQUEST_CHANGES', 'COMMENT']);
  assert.equal(reviewEndpoint.schema.properties.metadata.description, 'Optional submission metadata.');
});

test('normalizes existing writeback discovery adapter endpoints without changing generated paths', () => {
  const github = adapters.find((adapter) => adapter.slug === 'github');
  assert.ok(github);

  const normalized = normalizeWritebackDiscoveryAdapter(github);
  const issueEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/issues/new.json');
  assert.ok(issueEndpoint);
  assert.match(issueEndpoint.schema.properties.issue_field_values.description, /Issue fields are only available/);
  assert.deepEqual(issueEndpoint.schema.properties.type.type, ['string', 'null']);
  assert.deepEqual(issueEndpoint.resource, {
    name: 'issues',
    resourcePath: '/github/repos/{owner}/{repo}/issues',
    schemaPath: '/github/repos/{owner}/{repo}/issues/.schema.json',
    examplePath: '/github/repos/{owner}/{repo}/issues/.create.example.json',
    description: 'Creates a GitHub issue.',
    pathPatternSource: '^/github/repos/[^/]+/[^/]+/issues(?:/[^/]+(?:\\.json)?)?$',
    pathPatternLiteral: '/^\\/github\\/repos\\/[^\\/]+\\/[^\\/]+\\/issues(?:\\/[^\\/]+(?:\\.json)?)?$/',
    idPatternLiteral: '/^[1-9]\\d*$/',
    idPatternSource: '^[1-9]\\d*$',

    operations: ['create', 'update'],
  });

  const commentEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments/new.json');
  assert.ok(commentEndpoint);
  assert.deepEqual(commentEndpoint.resource, {
    name: 'issue-comments',
    resourcePath: '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments',
    schemaPath: '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments/.schema.json',
    examplePath: '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments/.create.example.json',
    description: 'Creates or updates a GitHub issue comment.',
    pathPatternSource: '^/github/repos/[^/]+/[^/]+/issues/[^/]+/comments(?:/[^/]+(?:\\.json|/meta\\.json)?)?$',
    pathPatternLiteral: '/^\\/github\\/repos\\/[^\\/]+\\/[^\\/]+\\/issues\\/[^\\/]+\\/comments(?:\\/[^\\/]+(?:\\.json|\\/meta\\.json)?)?$/',
    idPatternLiteral: '/^(?:meta|\\d+)$/',
    idPatternSource: '^(?:meta|\\d+)$',

    operations: ['create', 'update'],
  });
});

test('publishes Linear mounted-reference issue create fields', () => {
  const linear = adapters.find((adapter) => adapter.slug === 'linear');
  assert.ok(linear);

  const normalized = normalizeWritebackDiscoveryAdapter(linear);
  const issueEndpoint = normalized.endpoints.find(
    (endpoint) => endpoint.path === '/linear/issues/new.json'
  );

  assert.ok(issueEndpoint);
  assert.deepEqual(issueEndpoint.schema.required, ['title']);
  assert.deepEqual(issueEndpoint.schema.anyOf, [
    { required: ['teamId'] },
    { required: ['team'] },
  ]);
  assert.equal(issueEndpoint.schema.properties.team.type, 'object');
  assert.deepEqual(issueEndpoint.schema.properties.team.properties.key, {
    type: 'string',
    description: 'Linear team key, resolved through issue-create preflight.',
  });
  assert.equal(issueEndpoint.schema.properties.labels.type, 'array');
  assert.equal(issueEndpoint.schema.properties.labels.items.oneOf[1].type, 'object');
});

test('normalizes Notion page meta writebacks as pages resources', () => {
  const notion = adapters.find((adapter) => adapter.slug === 'notion');
  assert.ok(notion);

  const normalized = normalizeWritebackDiscoveryAdapter(notion);
  const databasePageEndpoint = normalized.endpoints.find(
    (endpoint) => endpoint.path === '/notion/databases/{databaseId}/pages/{pageId}/meta.json'
  );
  assert.ok(databasePageEndpoint);
  assert.equal(databasePageEndpoint.resource.name, 'pages');
  assert.equal(databasePageEndpoint.resource.resourcePath, '/notion/databases/{databaseId}/pages/{pageId}/meta.json');

  const standalonePageEndpoint = normalized.endpoints.find(
    (endpoint) => endpoint.path === '/notion/pages/{pageId}/meta.json'
  );
  assert.ok(standalonePageEndpoint);
  assert.equal(standalonePageEndpoint.resource.name, 'pages');
  assert.equal(standalonePageEndpoint.resource.resourcePath, '/notion/pages/{pageId}/meta.json');
});

test('normalizes GitLab slugged nested writeback paths to runtime matchers', () => {
  const gitlab = adapters.find((adapter) => adapter.slug === 'gitlab');
  assert.ok(gitlab);

  const normalized = normalizeWritebackDiscoveryAdapter(gitlab);
  const discussionEndpoint = normalized.endpoints.find((endpoint) =>
    endpoint.path === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/discussions/new.json'
  );
  const commentEndpoint = normalized.endpoints.find((endpoint) =>
    endpoint.path === '/gitlab/projects/{projectPath}/issues/{issueIid}__{slug}/comments/new.json'
  );

  assert.ok(discussionEndpoint, 'expected GitLab merge request discussion endpoint');
  assert.ok(commentEndpoint, 'expected GitLab issue comment endpoint');
  assert.deepEqual(discussionEndpoint.operations, ['create']);
  const discussionIds = new RegExp(discussionEndpoint.resource.idPatternSource);
  assert.equal(discussionIds.test('new'), false);
  assert.equal(discussionIds.test('draft-abc'), false);
  assert.equal(discussionIds.test('abc123'), true);
  assert.equal(
    discussionEndpoint.resource.pathPatternSource,
    '^/gitlab/projects/.+?/merge_requests/[^/]+(?:__[^/]+)?/discussions(?:/[^/]+(?:\\.json)?)?$',
  );
  assert.equal(
    commentEndpoint.resource.pathPatternSource,
    '^/gitlab/projects/.+?/issues/[^/]+(?:__[^/]+)?/comments(?:/[^/]+(?:\\.json)?)?$',
  );
});

test('keeps live GitHub pull request, ref, and close routes in generated resources', () => {
  const github = normalizeWritebackDiscoveryAdapter(adapters.find((adapter) => adapter.slug === 'github'));
  const byName = new Map(github.resources.map((resource) => [resource.name, resource]));

  // These literals match packages/github/src/resources.ts, which the
  // writeback handler routes against by resource name.
  assert.deepEqual(
    ['pull-requests', 'refs', 'close-pull-request'].map((name) => {
      const resource = byName.get(name);
      assert.ok(resource, `expected GitHub ${name} resource`);
      return [resource.resourcePath, resource.pathPatternLiteral, resource.idPatternLiteral, resource.schemaPath, resource.examplePath];
    }),
    [
      [
        '/github/repos/{owner}/{repo}/pull-requests',
        '/^\\/github\\/repos\\/[^\\/]+\\/[^\\/]+\\/pull-requests(?:\\/[^\\/]+(?:\\.json)?)?$/',
        '/^[1-9]\\d*$/',
        '/github/repos/{owner}/{repo}/pull-requests/.schema.json',
        '/github/repos/{owner}/{repo}/pull-requests/.create.example.json',
      ],
      [
        '/github/repos/{owner}/{repo}/refs',
        '/^\\/github\\/repos\\/[^\\/]+\\/[^\\/]+\\/refs(?:\\/[^\\/]+(?:\\.json)?)?$/',
        '/^refs\\/[^\\/]+\\/[^\\/].*$/',
        '/github/repos/{owner}/{repo}/refs/.schema.json',
        '/github/repos/{owner}/{repo}/refs/.create.example.json',
      ],
      [
        '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json',
        '/^\\/github\\/repos\\/[^\\/]+\\/[^\\/]+\\/pulls\\/[1-9]\\d*(?:__[^\\/]+)?\\/close\\.json$/',
        '/^[1-9]\\d*(?:__.*)?$/',
        '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json/.schema.json',
        '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json/.create.example.json',
      ],
    ],
  );
});

test('keeps the live Telegram message edit route ahead of the send route and sharing its schema', () => {
  const telegram = normalizeWritebackDiscoveryAdapter(adapters.find((adapter) => adapter.slug === 'telegram'));
  const [edit, send] = telegram.resources;

  assert.equal(edit.name, 'messages');
  assert.equal(edit.resourcePath, '/telegram/chats/{chatId}/messages/{messageId}.json');
  assert.equal(edit.pathPatternLiteral, '/^\\/telegram\\/chats\\/[^\\/]+\\/messages\\/\\d+\\.json$/');
  assert.equal(edit.idPatternLiteral, '/^\\d+$/');
  assert.equal(edit.schemaPath, '/telegram/chats/{chatId}/messages/.schema.json');
  assert.equal(edit.sharedDiscovery, true);
  assert.equal(edit.examplePath, undefined);
  assert.equal(send.resourcePath, '/telegram/chats/{chatId}/messages');
  assert.equal(send.schemaPath, edit.schemaPath);

  const editPattern = new RegExp(edit.pathPatternSource);
  assert.ok(editPattern.test('/telegram/chats/C123/messages/42.json'));
  assert.ok(!editPattern.test('/telegram/chats/C123/messages/relayfile-writeback--messages-1.json'));
  assert.ok(new RegExp(send.pathPatternSource).test('/telegram/chats/C123/messages/relayfile-writeback--messages-1.json'));
});

test('documents GitHub review comment replies at the review-comments path the router uses', () => {
  const github = normalizeWritebackDiscoveryAdapter(adapters.find((adapter) => adapter.slug === 'github'));
  const replies = github.resources.find((resource) => resource.name === 'replies');

  assert.ok(replies, 'expected GitHub replies resource');
  // Matches packages/github/src/resources.ts and PR_COMMENT_REPLY_WRITEBACK_PATH in writeback.ts.
  assert.equal(replies.resourcePath, '/github/repos/{owner}/{repo}/pulls/{pullNumber}/review-comments/{commentId}/replies');
  assert.equal(replies.schemaPath, '/github/repos/{owner}/{repo}/pulls/{pullNumber}/review-comments/{commentId}/replies/.schema.json');
  const pathPattern = new RegExp(replies.pathPatternSource);
  assert.ok(pathPattern.test('/github/repos/acme/widgets/pulls/42/review-comments/999/replies/reply-draft.json'));
  assert.ok(!pathPattern.test('/github/repos/acme/widgets/pulls/42/comments/999/replies/reply-draft.json'));
});

test('attaches optional layoutManifest-style writeback metadata by static path segments', () => {
  const github = adapters.find((adapter) => adapter.slug === 'github');
  assert.ok(github);

  const normalized = normalizeWritebackDiscoveryAdapter(github, {
    layoutManifest: githubLayoutManifest,
  });

  assert.equal(normalized.layoutManifest.provider, 'github');
  assert.deepEqual(normalized.layoutManifest.aliasSegments, ['by-id', 'by-name', 'by-title']);

  const issueEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/issues/new.json');
  assert.ok(issueEndpoint);
  assert.equal(issueEndpoint.resource.layoutResource.title, 'Issues');
  assert.deepEqual(issueEndpoint.resource.layoutWritebackResource, {
    path: '/github/repos/*/*/issues',
    schemaId: 'github/issue',
  });

  const commentEndpoint = normalized.endpoints.find((endpoint) => endpoint.path === '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments/new.json');
  assert.ok(commentEndpoint);
  assert.equal(commentEndpoint.resource.layoutResource.title, 'Issues');
  assert.deepEqual(commentEndpoint.resource.layoutWritebackResource, {
    path: '/github/repos/*/*/issues/comments',
    schemaId: 'github/issue-comment',
  });
});

test('does not match layout writeback resources with only a trailing dynamic segment in common', () => {
  const normalized = normalizeWritebackDiscoveryAdapter(
    {
      slug: 'example',
      title: 'Example',
      overview: 'Example adapter.',
      readPaths: [],
      endpoints: [
        {
          path: '/example/widgets/{widgetId}/new.json',
          description: 'Creates a widget child.',
          schema: {
            title: 'Create Widget Child',
            type: 'object',
            properties: {},
          },
          example: {},
        },
      ],
    },
    {
      layoutManifest: {
        provider: 'example',
        filenameConvention: '<slug>__<id>.json',
        aliasSegments: [],
        resources: [
          {
            path: '/example/widgets',
            title: 'Widgets',
            materialization: 'eager',
            aliasSegments: [],
            writebackResources: [
              { path: '/example/widgets', schemaId: 'example/widget' },
            ],
          },
        ],
      },
    },
  );

  assert.equal(normalized.endpoints[0].resource.layoutWritebackResource, undefined);
});

test('does not match layout writeback resources with static segments in different positions', () => {
  const normalized = normalizeWritebackDiscoveryAdapter(
    {
      slug: 'example',
      title: 'Example',
      overview: 'Example adapter.',
      readPaths: [],
      endpoints: [
        {
          path: '/example/widgets/{widgetId}/comments/{commentId}/new.json',
          description: 'Creates a comment child.',
          schema: {
            title: 'Create Comment Child',
            type: 'object',
            properties: {},
          },
          example: {},
        },
      ],
    },
    {
      layoutManifest: {
        provider: 'example',
        filenameConvention: '<slug>__<id>.json',
        aliasSegments: [],
        resources: [
          {
            path: '/example/widgets',
            title: 'Widgets',
            materialization: 'eager',
            aliasSegments: [],
            writebackResources: [
              { path: '/example/widgets/comments/*/*', schemaId: 'example/comment' },
            ],
          },
        ],
      },
    },
  );

  assert.equal(normalized.endpoints[0].resource.layoutWritebackResource, undefined);
});

test('normalizes adapter collections with layout manifests supplied as a provider map', () => {
  const normalized = normalizeWritebackDiscoveryData(adapters, {
    layoutManifests: {
      github: githubLayoutManifest,
    },
  });

  assert.equal(normalized.adapters.length, adapters.length);
  const github = normalized.adapters.find((adapter) => adapter.slug === 'github');
  const jira = normalized.adapters.find((adapter) => adapter.slug === 'jira');
  assert.ok(github?.layoutManifest);
  assert.equal(jira?.layoutManifest, undefined);
});

test('normalizes layout manifest paths to leading-slash paths', () => {
  assert.deepEqual(normalizeLayoutManifest(githubLayoutManifest).resources[1], {
    path: '/github/repos/*/*/issues',
    title: 'Issues',
    materialization: 'eager',
    aliasSegments: ['by-id', 'by-title'],
    writebackResources: [
      { path: '/github/repos/*/*/issues', schemaId: 'github/issue' },
      { path: '/github/repos/*/*/issues/comments', schemaId: 'github/issue-comment' },
    ],
  });
});

test('fullRecordSchema marks provider-managed fields read-only', () => {
  const schema = fullRecordSchema({
    title: 'Create Issue',
    type: 'object',
    required: ['title'],
    properties: {
      title: { type: 'string' },
    },
  });

  assert.equal(schema.title, 'Issue');
  assert.equal(schema.properties.id.readOnly, true);
  assert.equal(schema.properties.updatedAt.format, 'date-time');
  assert.equal(schema.properties.title.readOnly, undefined);
  assert.equal(schema.additionalProperties, false);
});

test('fullRecordSchema allows explicitly writable system field names', () => {
  const schema = fullRecordSchema({
    title: 'Answer Callback',
    type: 'object',
    required: ['callback_query_id'],
    'x-relayfile-writableSystemFields': ['url'],
    properties: {
      callback_query_id: { type: 'string', description: 'Callback query id.' },
      url: { type: 'string', format: 'uri', description: 'Optional URL opened by the client.' },
    },
  });

  assert.deepEqual(schema['x-relayfile-writableSystemFields'], ['url']);
  assert.equal(schema.properties.url.readOnly, undefined);
  assert.equal(schema.properties.id.readOnly, true);
});

test('generated full-record schemas keep system fields read-only where the data declares them', () => {
  const endpoints = normalizeWritebackDiscoveryData(adapters).adapters.flatMap((adapter) => adapter.endpoints);
  const cases = [
    ['/jira/projects/new.json', 'url', 'uri'],
    ['/dropbox/shared-folders/new.json', 'id', undefined],
    ['/dropbox/shared-links/new.json', 'url', 'uri'],
    ['/gmail/threads/new.json', 'id', undefined],
  ];
  for (const [path, field, format] of cases) {
    const endpoint = endpoints.find((candidate) => candidate.path === path);
    assert.ok(endpoint, path);
    const property = fullRecordSchema(endpoint.schema).properties[field];
    assert.equal(property?.readOnly, true, `${path} ${field}`);
    assert.equal(property?.format, format, `${path} ${field} format`);
  }
});

test('only reddit opts out of a generated resources.ts', () => {
  const manual = normalizeWritebackDiscoveryData(adapters).adapters
    .filter((adapter) => adapter.manualResourcesTs)
    .map((adapter) => adapter.slug);
  assert.deepEqual(manual, ['reddit']);
});

test('manualResourcesTsDrift accepts the hand-written reddit resources.ts', () => {
  const reddit = normalizeWritebackDiscoveryData(adapters).adapters.find((adapter) => adapter.slug === 'reddit');
  const resourcesTs = readFileSync(new URL('../packages/reddit/src/resources.ts', import.meta.url), 'utf8');
  assert.deepEqual(manualResourcesTsDrift(reddit, resourcesTs), []);
});

test('manualResourcesTsDrift reports name, path, schema, and count drift', () => {
  const reddit = normalizeWritebackDiscoveryData(adapters).adapters.find((adapter) => adapter.slug === 'reddit');
  const resourcesTs = readFileSync(new URL('../packages/reddit/src/resources.ts', import.meta.url), 'utf8');

  assert.deepEqual(manualResourcesTsDrift(reddit, resourcesTs.replace("path: '/reddit/subreddits',", "path: '/reddit/subs',")), [
    "reddit: hand-written src/resources.ts resource 0 path is /reddit/subs, data declares /reddit/subreddits",
  ]);
  assert.deepEqual(manualResourcesTsDrift(reddit, resourcesTs.replace("name: 'posts',", "name: 'post',")), [
    'reddit: hand-written src/resources.ts resource 1 name is post, data declares posts',
  ]);
  assert.deepEqual(
    manualResourcesTsDrift(reddit, resourcesTs.replace("schema: 'discovery/reddit/subreddits/.schema.json',", "schema: 'discovery/reddit/subreddit/.schema.json',")),
    ['reddit: hand-written src/resources.ts resource 0 schema is discovery/reddit/subreddit/.schema.json, data declares discovery/reddit/subreddits/.schema.json'],
  );
  const withoutPosts = resourcesTs.replace(/\n  \{\n    name: 'posts',[\s\S]*?\n  \},/, '');
  assert.deepEqual(manualResourcesTsDrift(reddit, withoutPosts), [
    'reddit: hand-written src/resources.ts declares 1 resources, data declares 2',
  ]);
});

test('generatedPathspecs covers discovery trees and only generated resources.ts files', () => {
  assert.deepEqual(generatedPathspecs([{ slug: 'intercom' }, { slug: 'reddit', manualResourcesTs: true }]), [
    'packages/intercom/discovery/',
    'packages/intercom/src/resources.ts',
    'packages/reddit/discovery/',
  ]);
});

test('orphanedGeneratedFiles reports tracked files a fresh generation no longer writes', () => {
  const expected = ['packages/gcs/discovery/gcs/.adapter.md', 'packages/gcs/discovery/gcs/objects/.schema.json'];
  assert.deepEqual(orphanedGeneratedFiles(expected, expected), []);
  assert.deepEqual(
    orphanedGeneratedFiles([...expected, 'packages/gcs/discovery/gcs/notifications/.schema.json', 'packages/gcs/discovery/gcs/notifications/.create.example.json'], expected),
    ['packages/gcs/discovery/gcs/notifications/.create.example.json', 'packages/gcs/discovery/gcs/notifications/.schema.json'],
  );
  // Expected paths built with Windows separators still match git's `/` paths.
  assert.deepEqual(orphanedGeneratedFiles(expected, expected.map((path) => path.replaceAll('/', '\\'))), []);
});

test('escapeMarkdownTableCell escapes literal pipes inside regex cells', () => {
  assert.equal(escapeMarkdownTableCell('/^(a|b)$/'), '/^(a\\|b)$/');
});

const githubLayoutManifest = {
  provider: 'github',
  filenameConvention: '<number>__<slug>/meta.json',
  aliasSegments: ['by-id', 'by-name', 'by-title'],
  resources: [
    {
      path: 'github/repos',
      title: 'Repositories',
      materialization: 'lazy',
      aliasSegments: ['by-name'],
      writebackResources: [],
    },
    {
      path: 'github/repos/*/*/issues',
      title: 'Issues',
      materialization: 'eager',
      aliasSegments: ['by-id', 'by-title'],
      writebackResources: [
        { path: 'github/repos/*/*/issues', schemaId: 'github/issue' },
        { path: 'github/repos/*/*/issues/comments', schemaId: 'github/issue-comment' },
      ],
    },
    {
      path: 'github/repos/*/*/pulls',
      title: 'Pull requests',
      materialization: 'eager',
      aliasSegments: ['by-id', 'by-title'],
      writebackResources: [
        { path: 'github/repos/*/*/pulls/reviews', schemaId: 'github/pull-request-review' },
      ],
    },
  ],
};


test('rejects unknown adapter multi-segment path parameter declarations', () => {
  const gitlab = adapters.find((adapter) => adapter.slug === 'gitlab');
  assert.deepEqual(normalizeWritebackDiscoveryAdapter(gitlab).multiSegmentParams, ['projectPath']);
  for (const multiSegmentParams of [['projectPth'], 'projectPath', [42]]) {
    assert.throws(() => normalizeWritebackDiscoveryAdapter({ ...gitlab, multiSegmentParams }), /invalid multiSegmentParams/);
  }
});

test('preserves the GitLab collection read path without changing its write or schema contract', () => {
  const gitlab = normalizeWritebackDiscoveryAdapter(adapters.find((adapter) => adapter.slug === 'gitlab'));
  const endpoint = gitlab.endpoints.find((entry) => entry.path === '/gitlab/projects/{projectPath}/merge-requests/new.json');
  assert.equal(endpoint.resource.readPath, '/gitlab/projects/{projectPath}/merge_requests');
  assert.equal(endpoint.resource.resourcePath, '/gitlab/projects/{projectPath}/merge-requests');
  assert.equal(endpoint.resource.schemaPath, '/gitlab/projects/{projectPath}/merge-requests/.schema.json');
  assert.equal(Object.hasOwn(endpoint.schema, 'readPath'), false);
  assert.equal(gitlab.resources.filter((resource) => resource.readPath !== undefined).length, 1);
});

test('discovery regeneration retains the GitLab read-path metadata consumed by the catalog', async () => {
  const outDir = mkdtempSync(join(tmpdir(), 'writeback-read-path-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./generate-writeback-discovery.mjs', import.meta.url)), '--out-dir', outDir]);
    const generated = readFileSync(join(outDir, 'packages/gitlab/src/resources.ts'), 'utf8');
    // CI builds before this suite. Generate the catalog from the freshly
    // generated source, not the checkout's already-correct resources or dist.
    writeFileSync(join(outDir, 'packages/gitlab/package.json'), JSON.stringify({ name: '@relayfile/adapter-gitlab' }));
    const { generateWritebackPathCatalog } = await import('../packages/core/dist/src/writeback-paths/catalog-generator.js');
    const { catalog } = await generateWritebackPathCatalog(outDir);
    assert.deepEqual(catalog.gitlab['merge-requests'].find((entry) => entry.path === '/gitlab/projects/{projectPath}/merge-requests'), {
      path: '/gitlab/projects/{projectPath}/merge-requests',
      readPath: '/gitlab/projects/{projectPath}/merge_requests',
      params: ['projectPath'],
      multiSegmentParams: ['projectPath'],
    });
    assert.match(generated, /readonly readPath\?: string;/);
    assert.match(generated, /path: "\/gitlab\/projects\/\{projectPath\}\/merge-requests",\n    readPath: "\/gitlab\/projects\/\{projectPath\}\/merge_requests",/);
    assert.equal(generated, readFileSync(new URL('../packages/gitlab/src/resources.ts', import.meta.url), 'utf8'));
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});


test('Zendesk generated resources admit named writebacks without admitting grouped aliases', () => {
  const normalized = normalizeWritebackDiscoveryAdapter(adapters.find((adapter) => adapter.slug === 'zendesk'));
  for (const path of ['/zendesk/tickets/42.json', '/zendesk/connections/internal/tickets/42.json', '/zendesk/connections/internal/users/42.json', '/zendesk/connections/internal/tickets/42/comments/reply.json']) {
    assert.ok(normalized.resources.some((resource) => new RegExp(resource.pathPatternSource).test(path)), path);
  }
  assert.equal(normalized.resources.some((resource) => new RegExp(resource.pathPatternSource).test('/zendesk/connections/internal/tickets/by-id/42.json')), false);
});
