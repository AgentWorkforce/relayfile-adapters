import {
  applyEndpointContract,
  loadWritebackContracts,
} from './writeback-contracts.mjs';

export function normalizeWritebackDiscoveryData(adapters, options = {}) {
  const layoutManifestByProvider = normalizeLayoutManifestInput(options.layoutManifests);
  const contractsByProvider = options.contracts ?? loadWritebackContracts(options.contractRoot);
  return {
    adapters: adapters.map((adapter) =>
      normalizeWritebackDiscoveryAdapter(adapter, {
        layoutManifest: layoutManifestByProvider.get(adapter.slug),
        contract: contractsByProvider.get(adapter.slug),
      }),
    ),
  };
}

export function normalizeWritebackDiscoveryAdapter(adapter, options = {}) {
  const layoutManifest = options.layoutManifest
    ? normalizeLayoutManifest(options.layoutManifest)
    : undefined;
  const adapterContract = Object.hasOwn(options, 'contract')
    ? options.contract
    : loadWritebackContracts(options.contractRoot).get(adapter.slug);
  const endpoints = adapter.endpoints.map((endpoint) => {
    const contractedEndpoint = applyEndpointContract(endpoint, adapterContract);
    const resource = normalizeWritebackEndpointResource(adapter.slug, contractedEndpoint, layoutManifest);
    if (adapter.connectionNamespaceDirectory) {
      if (!/^[a-z][a-z0-9-]*$/u.test(adapter.connectionNamespaceDirectory)) throw new Error(`${adapter.slug}: invalid connection namespace directory`);
      const prefix = `^/${adapter.slug}/`;
      if (!resource.pathPatternSource.startsWith(prefix)) throw new Error(`${adapter.slug}: resource is outside its connection namespace root`);
      resource.pathPatternSource = prefix + `(?:${escapeRegex(adapter.connectionNamespaceDirectory)}/[^/]+/)?` + resource.pathPatternSource.slice(prefix.length);
      resource.pathPatternLiteral = patternLiteral(resource.pathPatternSource);
    }
    return { ...contractedEndpoint, resource };
  });
  if (adapter.multiSegmentParams !== undefined && (
    !Array.isArray(adapter.multiSegmentParams) ||
    adapter.multiSegmentParams.some((name) => typeof name !== 'string' || !endpoints.some((endpoint) => endpoint.resource.resourcePath.includes(`{${name}}`)))
  )) throw new Error(`${adapter.slug}: invalid multiSegmentParams declaration`);
  return {
    slug: adapter.slug,
    ...(adapter.multiSegmentParams ? { multiSegmentParams: adapter.multiSegmentParams } : {}),
    title: adapter.title,
    overview: adapter.overview,
    ...(adapter.mountLabel ? { mountLabel: adapter.mountLabel } : {}),
    ...(adapter.manualResourcesTs ? { manualResourcesTs: true } : {}),
    readPaths: adapter.readPaths.map(([path, description]) => [path, description]),
    ...(layoutManifest ? { layoutManifest } : {}),
    endpoints,
    resources: endpoints.map((endpoint) => endpoint.resource),
  };
}

// The generator skips resources.ts for adapters marked `manualResourcesTs`, so
// check the fields it would have written (name, path, schema) still match the
// data, in order. Returns failure messages; empty when the file is in sync.
export function manualResourcesTsDrift(adapter, resourcesTs) {
  const read = (field) => [...resourcesTs.matchAll(new RegExp(`^\\s*${field}:\\s*(['"])(.*?)\\1,`, 'gm'))].map((match) => match[2]);
  const names = read('name');
  const paths = read('path');
  const schemas = read('schema');
  const failures = [];
  const label = `${adapter.slug}: hand-written src/resources.ts`;
  if (names.length !== adapter.resources.length) {
    failures.push(`${label} declares ${names.length} resources, data declares ${adapter.resources.length}`);
  }
  adapter.resources.slice(0, names.length).forEach((resource, index) => {
    const expected = { name: resource.name, path: resource.resourcePath, schema: `discovery${resource.schemaPath}` };
    const actual = { name: names[index], path: paths[index], schema: schemas[index] };
    for (const field of ['name', 'path', 'schema']) {
      if (actual[field] !== expected[field]) {
        failures.push(`${label} resource ${index} ${field} is ${actual[field]}, data declares ${expected[field]}`);
      }
    }
  });
  return failures;
}

// Git pathspecs for every file the generator owns: each data adapter's
// discovery tree, plus its src/resources.ts unless it is hand-written.
export function generatedPathspecs(adapters) {
  return adapters.flatMap((adapter) => [
    `packages/${adapter.slug}/discovery/`,
    ...(adapter.manualResourcesTs ? [] : [`packages/${adapter.slug}/src/resources.ts`]),
  ]);
}

// Tracked generated files that a fresh generation no longer writes (e.g. the
// schema of a removed endpoint). Regenerating in place never deletes these.
// Paths are compared with `/` separators (git's form) so Windows paths match.
export function orphanedGeneratedFiles(trackedPaths, expectedPaths) {
  const toPosix = (path) => path.replaceAll('\\', '/');
  const expected = new Set(expectedPaths.map(toPosix));
  return trackedPaths.map(toPosix).filter((path) => !expected.has(path)).sort();
}

export function fullRecordSchema(schema) {
  const writableSystemFields = new Set(schema['x-relayfile-writableSystemFields'] ?? []);
  const systemProperties = {
    id: readOnlyString('Provider canonical record id.'),
    createdAt: readOnlyString('Provider creation timestamp.', 'date-time'),
    updatedAt: readOnlyString('Provider last update timestamp.', 'date-time'),
    url: readOnlyString('Provider URL for the record.', 'uri'),
    identifier: readOnlyString('Provider human-readable identifier or key.'),
    provider: readOnlyString('Relayfile provider name.'),
    objectType: readOnlyString('Relayfile object type.'),
    objectId: readOnlyString('Relayfile object id.'),
    workspaceId: readOnlyString('Relayfile workspace id.'),
    connectionId: readOnlyString('Relayfile connection id.'),
    _webhook: {
      type: 'object',
      description: 'Provider webhook metadata captured during sync.',
      readOnly: true,
      additionalProperties: true,
    },
    _connection: {
      type: 'object',
      description: 'Relayfile connection metadata captured during sync.',
      readOnly: true,
      additionalProperties: true,
    },
  };
  const properties = {
    ...Object.fromEntries(
      Object.entries(systemProperties).filter(([field]) => !writableSystemFields.has(field)),
    ),
    ...schema.properties,
  };

  return {
    ...schema,
    ...(writableSystemFields.size > 0
      ? { 'x-relayfile-writableSystemFields': [...writableSystemFields] }
      : {}),
    title: schema.title.replace(/^Create /, ''),
    description: 'Full resource record schema. Fields marked readOnly are synced from the provider and cannot be written by agents.',
    properties,
    additionalProperties: false,
  };
}

export function escapeMarkdownTableCell(value) {
  return value.replace(/\|/g, '\\|');
}

export function normalizeWritebackEndpointResource(adapterSlug, endpoint, layoutManifest) {
  const resourcePath = endpoint.path.replace(/\/new\.json$/, '');
  // Routes that share another resource's discovery files (e.g. an edit route
  // reusing the collection's send schema) point their schema/example there.
  const discoveryPath = endpoint.discoveryPath ?? resourcePath;
  const layoutMatch = layoutManifest ? findLayoutWritebackResource(layoutManifest, resourcePath) : undefined;
  return {
    name: resourceNameFor(adapterSlug, resourcePath),
    resourcePath,
    ...(endpoint.readPath !== undefined ? { readPath: endpoint.readPath } : {}),
    schemaPath: `${discoveryPath}/.schema.json`,
    ...(endpoint.discoveryPath ? { sharedDiscovery: true } : {}),
    ...(endpoint.createSupported === false || endpoint.example === undefined
      ? {}
      : { examplePath: `${discoveryPath}/.create.example.json` }),
    description: endpoint.description,
    pathPatternSource: pathPatternSourceFor(adapterSlug, resourcePath),
    pathPatternLiteral: patternLiteral(pathPatternSourceFor(adapterSlug, resourcePath)),
    ...idPatternFor(adapterSlug, resourcePath),
    ...(Array.isArray(endpoint.operations) ? { operations: [...endpoint.operations] } : {}),
    ...(endpoint.idPatternNote ? { idPatternNote: endpoint.idPatternNote } : {}),
    ...(layoutMatch
      ? {
          layoutResource: layoutMatch.resource,
          layoutWritebackResource: layoutMatch.writebackResource,
        }
      : {}),
  };
}

export function normalizeLayoutManifest(manifest) {
  return {
    provider: manifest.provider,
    filenameConvention: manifest.filenameConvention,
    aliasSegments: [...(manifest.aliasSegments ?? [])],
    resources: (manifest.resources ?? []).map((resource) => ({
      path: normalizeLayoutPath(resource.path),
      title: resource.title,
      materialization: resource.materialization,
      aliasSegments: [...(resource.aliasSegments ?? [])],
      writebackResources: (resource.writebackResources ?? []).map((writebackResource) => ({
        path: normalizeLayoutPath(writebackResource.path),
        schemaId: writebackResource.schemaId,
      })),
    })),
  };
}

function normalizeLayoutManifestInput(layoutManifests) {
  if (!layoutManifests) {
    return new Map();
  }
  if (layoutManifests instanceof Map) {
    return new Map([...layoutManifests].map(([provider, manifest]) => [provider, normalizeLayoutManifest(manifest)]));
  }
  if (Array.isArray(layoutManifests)) {
    return new Map(layoutManifests.map((manifest) => [manifest.provider, normalizeLayoutManifest(manifest)]));
  }
  return new Map(
    Object.entries(layoutManifests).map(([provider, manifest]) => [
      provider,
      normalizeLayoutManifest({ provider, ...manifest }),
    ]),
  );
}

function findLayoutWritebackResource(layoutManifest, resourcePath) {
  const targetSegments = pathSegments(resourcePath);
  for (const resource of layoutManifest.resources) {
    for (const writebackResource of resource.writebackResources) {
      if (layoutPathMatchesResource(pathSegments(writebackResource.path), targetSegments)) {
        return { resource, writebackResource };
      }
    }
  }
  return undefined;
}

function pathSegments(path) {
  return normalizeLayoutPath(path)
    .split('/')
    .filter(Boolean);
}

function layoutPathMatchesResource(layoutSegments, resourceSegments) {
  let resourceIndex = 0;

  for (const layoutSegment of layoutSegments) {
    const resourceSegment = resourceSegments[resourceIndex];
    if (resourceSegment === undefined) {
      return false;
    }

    if (isDynamicSegment(layoutSegment)) {
      if (!isDynamicSegment(resourceSegment)) {
        return false;
      }
      resourceIndex += 1;
      continue;
    }

    while (isDynamicSegment(resourceSegments[resourceIndex])) {
      resourceIndex += 1;
    }

    if (resourceSegments[resourceIndex] !== layoutSegment) {
      return false;
    }
    resourceIndex += 1;
  }

  return resourceIndex === resourceSegments.length;
}

function isDynamicSegment(segment) {
  return segment === '*' || /^\{[^}]+\}$/.test(segment);
}

function normalizeLayoutPath(path) {
  return `/${String(path).replace(/^\/+/, '').replace(/\/+$/, '')}`;
}

function readOnlyString(description, format) {
  return {
    type: 'string',
    ...(format ? { format } : {}),
    description,
    readOnly: true,
  };
}

function resourceNameFor(adapterSlug, resourcePath) {
  if (adapterSlug === 'gitlab') {
    if (
      resourcePath === '/gitlab/projects/{projectPath}/issues' ||
      resourcePath === '/gitlab/projects/{projectPath}/issues/{issueIid}__{slug}/meta.json'
    ) {
      return 'issues';
    }
    if (
      resourcePath === '/gitlab/projects/{projectPath}/merge-requests' ||
      resourcePath === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/meta.json'
    ) {
      return 'merge-requests';
    }
    if (resourcePath.endsWith('/merge.json')) return 'merge';
    if (resourcePath.endsWith('/close.json')) return 'close-merge-request';
  }
  if (adapterSlug === 'github' && resourcePath === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json') {
    return 'close-pull-request';
  }
  if (adapterSlug === 'github' && resourcePath.includes('/issues/') && resourcePath.endsWith('/comments')) {
    return 'issue-comments';
  }
  if (adapterSlug === 'slack' && resourcePath.includes('/users/') && resourcePath.endsWith('/messages')) {
    return 'direct-messages';
  }
  if (adapterSlug === 'linear' && resourcePath.includes('/agent-sessions/') && resourcePath.endsWith('/activities')) {
    return 'agent-activities';
  }
  if (adapterSlug === 'linear' && resourcePath === '/linear/projects/{projectId}/meta.json') {
    return 'projects';
  }
  if (adapterSlug === 'linear' && resourcePath === '/linear/projects/{projectId}/add-issues.json') {
    return 'project-issue-assignments';
  }
  if (
    adapterSlug === 'notion' &&
    (resourcePath === '/notion/databases/{databaseId}/pages/{pageId}/meta.json' ||
      resourcePath === '/notion/pages/{pageId}/meta.json')
  ) {
    return 'pages';
  }
  const last = resourcePath.split('/').filter(Boolean).at(-1);
  if (!last) return adapterSlug;
  if (/^\{[^}]+\}\.json$/u.test(last)) {
    return resourcePath.split('/').filter(Boolean).at(-2) ?? adapterSlug;
  }
  return last.replace(/\.(?:json|md)$/u, '');
}

function pathPatternSourceFor(adapterSlug, resourcePath) {
  if (adapterSlug === 'shortcut') {
    return `^${escapeRegex(resourcePath)}(?:/(?!_index\\.json$)[^/]+(?:\\.json)?)?$`;
  }
  if (adapterSlug === 'dropbox') {
    if (resourcePath === '/dropbox/files' || resourcePath === '/dropbox/folders') {
      return `^${escapeRegex(resourcePath)}/(?!_index\\.json$)(?!by-(?:id|path)/)[^/]+(?:\\.json)?$`;
    }
    if (resourcePath === '/dropbox/shared-folders' || resourcePath === '/dropbox/shared-links') {
      return `^${escapeRegex(resourcePath)}/(?!_index\\.json$)(?:by-id/)?[^/]+(?:\\.json)?$`;
    }
  }
  if (adapterSlug === 'slack' && resourcePath === '/slack/channels/{channelId}/messages') {
    return '^/slack/channels/[^/]+/messages(?:/[^/]+(?:\\.json|/meta\\.json)?)?$';
  }
  if (adapterSlug === 'gitlab' && resourcePath.includes('/merge_requests/{mergeRequestIid}__{slug}/discussions')) {
    return '^/gitlab/projects/.+?/merge_requests/[^/]+(?:__[^/]+)?/discussions(?:/[^/]+(?:\\.json)?)?$';
  }
  if (adapterSlug === 'gitlab' && resourcePath.includes('/issues/{issueIid}__{slug}/comments')) {
    return '^/gitlab/projects/.+?/issues/[^/]+(?:__[^/]+)?/comments(?:/[^/]+(?:\\.json)?)?$';
  }
  if (adapterSlug === 'gitlab' && resourcePath === '/gitlab/projects/{projectPath}/issues/{issueIid}__{slug}/meta.json') {
    return '^/gitlab/projects/.+?/issues/[1-9]\\d*(?:__[^/]+)?/meta\\.json$';
  }
  if (adapterSlug === 'gitlab' && resourcePath === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/meta.json') {
    return '^/gitlab/projects/.+?/merge_requests/[1-9]\\d*(?:__[^/]+)?/meta\\.json$';
  }
  if (adapterSlug === 'gitlab' && resourcePath === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/merge.json') {
    return '^/gitlab/projects/.+?/merge_requests/[1-9]\\d*(?:__[^/]+)?/merge\\.json$';
  }
  if (adapterSlug === 'gitlab' && resourcePath === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/close.json') {
    return '^/gitlab/projects/.+?/merge_requests/[1-9]\\d*(?:__[^/]+)?/close\\.json$';
  }
  if (adapterSlug === 'github' && resourcePath === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/merge.json') {
    return '^/github/repos/[^/]+/[^/]+/pulls/[1-9]\\d*(?:__[^/]+)?/merge\\.json$';
  }
  if (adapterSlug === 'github' && resourcePath === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json') {
    return '^/github/repos/[^/]+/[^/]+/pulls/[1-9]\\d*(?:__[^/]+)?/close\\.json$';
  }
  if (adapterSlug === 'telegram' && resourcePath === '/telegram/chats/{chatId}/messages/{messageId}.json') {
    // Numeric message ids only, so non-numeric create drafts fall through to
    // the collection route.
    return '^/telegram/chats/[^/]+/messages/\\d+\\.json$';
  }
  if (adapterSlug === 'github' && resourcePath === '/github/repos/{owner}/{repo}/issues/{issueNumber}/comments') {
    // Issue comments are directory records (`comments/<id>/meta.json`); the
    // legacy flat leaf (`comments/<id>.json`) stays matchable for create
    // drafts and pre-migration mirrors.
    return '^/github/repos/[^/]+/[^/]+/issues/[^/]+/comments(?:/[^/]+(?:\\.json|/meta\\.json)?)?$';
  }

  const resourceSegments = resourcePath.split('/').filter(Boolean).map((segment) => {
    if (segment === '{projectPath}') {
      return '.+?';
    }
    if (/^\{[^}]+\}$/.test(segment)) {
      return '[^/]+';
    }
    if (segment.includes('{')) {
      return escapeRegex(segment).replace(/\\\{[^}]+\\\}/g, '[^/]+');
    }
    return escapeRegex(segment);
  });
  if (/\.(?:json|md)$/u.test(resourcePath)) {
    return `^/${resourceSegments.join('/')}$`;
  }
  return `^/${resourceSegments.join('/')}(?:/[^/]+(?:\\.json)?)?$`;
}

function idPatternFor(adapterSlug, resourcePath) {
  if (adapterSlug === 'shortcut') {
    return pattern('^(?!_index$)(?:[0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}|[A-Za-z0-9_.~-]+__(?:[0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32}))$', 'i');
  }
  if (adapterSlug === 'linear') {
    if (resourcePath.includes('/agent-sessions/') && resourcePath.endsWith('/activities')) {
      return pattern('^(?:activity_[A-Za-z0-9_-]+|[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$', 'i');
    }
    if (
      resourcePath === '/linear/projects/{projectId}/meta.json' ||
      resourcePath === '/linear/projects/{projectId}/add-issues.json'
    ) {
      return pattern('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', 'i');
    }
    return pattern('^(?:[A-Za-z0-9_.~-]+(?:--|__))?(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$', 'i');
  }
  if (adapterSlug === 'notion') {
    return pattern('^(?:[A-Za-z0-9_.~-]+(?:--|__))?(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$', 'i');
  }
  if (adapterSlug === 'slack') {
    if (resourcePath.includes('/users/') && resourcePath.endsWith('/messages')) {
      return pattern('^$');
    }
    if (resourcePath === '/slack/channels/{channelId}/messages') {
      return pattern('^(?:meta|(?:[A-Za-z0-9_.:-]+--)?\\d{10,}(?:_\\d+)?)$');
    }
    if (resourcePath.endsWith('/replies')) {
      return pattern('^(?:[A-Za-z0-9_.:-]+--)?\\d{10,}(?:_\\d+)?$');
    }
    return pattern('^[A-Za-z0-9_.:-]+(?:--[A-Za-z0-9_.:-]+)*$');
  }
  if (adapterSlug === 'gitlab') {
    if (resourcePath === '/gitlab/projects/{projectPath}/issues') {
      return pattern('^[1-9]\\d*$');
    }
    if (resourcePath.endsWith('/comments')) return pattern('^[1-9]\\d*$');
    if (resourcePath.endsWith('/discussions')) return pattern('^(?!(?:draft-|new$))[A-Za-z0-9_.:-]+$');
    if (resourcePath === '/gitlab/projects/{projectPath}/merge-requests') {
      return pattern('^[1-9]\\d*$');
    }
    if (resourcePath === '/gitlab/projects/{projectPath}/refs') {
      return pattern('^$');
    }
    if (
      resourcePath === '/gitlab/projects/{projectPath}/issues/{issueIid}__{slug}/meta.json' ||
      resourcePath === '/gitlab/projects/{projectPath}/merge_requests/{mergeRequestIid}__{slug}/meta.json' ||
      resourcePath.endsWith('/merge.json') ||
      resourcePath.endsWith('/close.json')
    ) {
      return pattern('^[1-9]\\d*(?:__.*)?$');
    }
    return pattern('^[A-Za-z0-9_.:-]+$');
  }
  if (adapterSlug === 'granola') {
    return resourcePath.endsWith('/folders')
      ? pattern('^fol_[A-Za-z0-9]{14}$')
      : pattern('^not_[A-Za-z0-9]{14}$');
  }
  if (adapterSlug === 'reddit') {
    return resourcePath.endsWith('/posts')
      ? pattern('^[A-Za-z0-9_/-]+$')
      : pattern('^[A-Za-z0-9_][A-Za-z0-9_-]{1,63}$');
  }
  if (adapterSlug === 'telegram' && resourcePath === '/telegram/chats/{chatId}/messages/{messageId}.json') {
    return pattern('^\\d+$');
  }
  if (adapterSlug === 'github') {
    if (resourcePath.endsWith('/pull-requests')) {
      return pattern('^[1-9]\\d*$');
    }
    if (resourcePath.endsWith('/refs')) {
      // Canonical ref filenames percent-encode the full normalized ref.
      return pattern('^refs/[^/]+/[^/].*$');
    }
    if (
      resourcePath === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/merge.json' ||
      resourcePath === '/github/repos/{owner}/{repo}/pulls/{pullNumber}/close.json'
    ) {
      return pattern('^[1-9]\\d*(?:__.*)?$');
    }
    if (resourcePath.endsWith('/issues')) {
      return pattern('^[1-9]\\d*$');
    }
    if (resourcePath.endsWith('/comments')) {
      // `meta` is the filename stem of a directory record's canonical file
      // (`comments/<id>/meta.json`); the writeback handler re-derives the
      // numeric comment id from the full path. Mirrors the slack messages
      // resource.
      return pattern('^(?:meta|\\d+)$');
    }
    return pattern('^\\d+$');
  }
  if (adapterSlug === 'hubspot') {
    return pattern('^\\d+$');
  }
  if (adapterSlug === 'pipedrive' || adapterSlug === 'asana') {
    return pattern('^(?:[A-Za-z0-9_.~-]+--)?\\d+$');
  }
  if (adapterSlug === 'jira') {
    if (resourcePath.endsWith('/transitions')) {
      return pattern('^$');
    }
    return resourcePath.includes('/comments')
      ? pattern('^(?:[A-Za-z0-9_.~-]+(?:--|__))?\\d+$')
      : pattern('^(?:[A-Za-z0-9_.~-]+(?:--|__)(?:[A-Z][A-Z0-9]+(?:-\\d+)?|\\d+)|[A-Z][A-Z0-9]+-\\d+|\\d+)$');
  }
  if (adapterSlug === 'salesforce') {
    return pattern('^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$');
  }
  if (adapterSlug === 'teams') {
    return pattern('^[A-Za-z0-9_.=!-]+$');
  }
  if (adapterSlug === 'clickup') {
    return pattern('^(?:[A-Za-z0-9_.~-]+--)?[A-Za-z0-9_]+$');
  }
  if (adapterSlug === 'confluence') {
    return pattern('^(?:[A-Za-z0-9_.~-]+(?:--|__))?\\d+$');
  }
  if (adapterSlug === 'intercom') {
    return pattern('^[A-Za-z0-9_-]+$');
  }
  if (adapterSlug === 'zendesk') {
    return pattern('^\\d+$');
  }
  if (adapterSlug === 'google-calendar') {
    return pattern('^[a-v0-9]{5,1024}$');
  }
  if (adapterSlug === 'gmail') {
    if (resourcePath.endsWith('/drafts')) {
      // Gmail draft ids are an `r` followed by digits, optionally hyphenated
      // (e.g. `r-4692061400304996596`, `r1234567890`). Keeping the canonical
      // pattern this narrow is what makes every human-chosen filename a create
      // draft, per the file-native writeback contract — the permissive default
      // would classify `ask-storebrand.json` as canonical and issue a draft
      // update for an id that does not exist.
      return pattern('^r-?\\d+$');
    }
    return pattern('^[A-Za-z0-9_.:-]+$');
  }
  return pattern('^[A-Za-z0-9_.:-]+$');
}

function pattern(source, flags = '') {
  return {
    idPatternLiteral: patternLiteral(source, flags),
    idPatternSource: source,
  };
}

function patternLiteral(source, flags = '') {
  return `/${source.replaceAll('/', '\\/')}/${flags}`;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
