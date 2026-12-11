import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  escapeMarkdownTableCell,
  fullRecordSchema,
  normalizeWritebackDiscoveryData,
} from './writeback-discovery-normalizer.mjs';
import { adapters } from './writeback-discovery-data.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
// `--out-dir <dir>` writes the generated tree under <dir> instead of the repo,
// so checks can compute the expected output set without touching the checkout.
const outDirIndex = process.argv.indexOf('--out-dir');
const outDirValue = outDirIndex === -1 ? undefined : process.argv[outDirIndex + 1];
if (outDirIndex !== -1 && (!outDirValue || outDirValue.startsWith('-'))) {
  console.error('Usage: node scripts/generate-writeback-discovery.mjs [--out-dir <dir>]');
  process.exit(2);
}
const outRoot = outDirValue === undefined ? root : resolve(outDirValue);
const normalizedAdapters = normalizeWritebackDiscoveryData(adapters).adapters;

for (const adapter of normalizedAdapters) {
  const adapterRoot = join(outRoot, 'packages', adapter.slug, 'discovery', adapter.slug);
  await writeDiscoveryFile(join(adapterRoot, '.adapter.md'), renderAdapterReadme(adapter));
  // Adapters whose routing patterns the generator cannot express keep a hand-written resources.ts.
  if (!adapter.manualResourcesTs) {
    await writeDiscoveryFile(join(outRoot, 'packages', adapter.slug, 'src', 'resources.ts'), renderResourcesTs(adapter));
  }

  for (const endpoint of adapter.endpoints) {
    const resource = endpoint.resource;
    // The owning endpoint writes shared schema/example files.
    if (resource.sharedDiscovery) continue;
    await writeDiscoveryFile(
      join(outRoot, 'packages', adapter.slug, 'discovery', resource.schemaPath.slice(1)),
      `${JSON.stringify(fullRecordSchema(endpoint.schema), null, 2)}\n`,
    );
    if (resource.examplePath && endpoint.example !== undefined) {
      await writeDiscoveryFile(
        join(outRoot, 'packages', adapter.slug, 'discovery', resource.examplePath.slice(1)),
        `${JSON.stringify(endpoint.example, null, 2)}\n`,
      );
    } else {
      await removeDiscoveryFile(join(outRoot, 'packages', adapter.slug, 'discovery', `${resource.resourcePath}/.create.example.json`.replace(/^\//, '')));
    }
  }
}

async function writeDiscoveryFile(path, content) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

async function removeDiscoveryFile(path) {
  try {
    await unlink(path);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function renderAdapterReadme(adapter) {
  const resources = adapter.resources;
  const lines = [
    `# ${adapter.title}`,
    '',
    adapter.overview,
    '',
    adapter.mountLabel ?? 'Read-only mounts:',
    ...adapter.readPaths.map(([path, description]) => `- \`${path}\` - ${description}`),
    '',
    'Resources:',
    '',
    `Schema and create example files are served under the \`/discovery\` mount root (\`/discovery/${adapter.slug}/...\`), not beside the live resource directory.`,
    '',
    '| Resource | Schema | Create example | ID pattern | What it does |',
    '|---|---|---|---|---|',
    ...resources.map((resource) => `| \`${resourceWritePath(resource)}\` | \`${discoveryMountPath(resource.schemaPath)}\` | ${resource.examplePath ? `\`${discoveryMountPath(resource.examplePath)}\`${exampleLabel(resource) === 'Payload example' ? ' (payload example)' : ''}` : '—'} | ${resourceIdPatternCell(resource)} | ${resource.description} |`),
    '',
    '## Operations',
    '',
    '| To... | Do... |',
    '|---|---|',
    '| Read | `cat <canonical-resource-path>` after listing the resource directory or following an alias when one is available. Use the resource table and ID patterns below to determine whether a resource uses a bare id, an adapter-specific slug/id filename, or an exact sidecar path such as `content.md`. |',
    ...renderOperationRows(adapter.endpoints),
    '',
    '## ID Patterns',
    ...resources.map((resource) => renderIdPattern(resource)),
    '',
    '## Write field contracts',
    '',
    ...adapter.endpoints.flatMap((endpoint) => renderEndpointContract(endpoint)),
    '## Create Examples',
    'Read the resource `.schema.json` under `/discovery` first, then use the sibling `.create.example.json` as a minimal create document when the resource advertises one. The example intentionally omits read-only fields.',
    ...(adapter.resources.some((resource) => resource.examplePath && exampleLabel(resource) === 'Payload example')
      ? ['Examples labelled `Payload example` belong to resources that do not support `create`: write them to the canonical resource path as an update payload, never as a create draft.']
      : []),
    '',
  ];

  return `${lines.join('\n')}`;
}

// Generic operation rows. Rows are never dropped (adapters can route
// operations outside declared resources), but when a declared resource
// omits an operation the row says so.
function renderOperationRows(endpoints) {
  const declared = endpoints.filter((endpoint) => Array.isArray(endpoint.operations));
  const exceptions = (operation) => declared.some((endpoint) => !endpoint.operations.includes(operation))
    ? ` Resources that list an \`Operations:\` line without \`${operation}\` reject this; it does not apply to resources without an \`Operations:\` line.`
    : '';
  return [
    `| Edit | Write the resource update payload to the canonical resource path. For JSON resources, included mutable fields PATCH; fields marked \`readOnly\` in \`.schema.json\` are rejected.${exceptions('update')} |`,
    `| Create | For resources with a create example, write JSON to any non-canonical filename such as \`create request.json\`. The adapter creates the record at its canonical resource path and rewrites the draft as \`{ "created": "<real-id>", "path": "<canonical-resource-path>", "url": "<provider-url>" }\`. Resources whose ID pattern is \`exact file path\` are written in place and never created from drafts.${exceptions('create')} |`,
    '| Ignore | Editor scratch files named `partial.json`, `.tmp.json`, `.partial.json`, `*.tmp.json`, or `*.partial.json` are ignored and never treated as create drafts. |',
    `| Delete | \`rm <canonical-resource-path>\` for canonical records.${exceptions('delete')} |`,
  ];
}

// Update-only resources still ship an example document, but it is a payload
// shape for writing the canonical file, not a create draft.
function exampleLabel(resource) {
  return resource.operations && !resource.operations.includes('create') ? 'Payload example' : 'Create example';
}

function renderEndpointContract(endpoint) {
  const resource = endpoint.resource;
  const required = new Set(endpoint.schema.required ?? []);
  const fieldNames = Object.keys(endpoint.schema.properties ?? {});
  const optional = fieldNames.filter((fieldName) => !required.has(fieldName));
  // Only advertise operations the data declares. Defaulting to all three
  // overstated create-only and update-only routes.
  const operations = endpoint.operations;
  const fields = renderSchemaFields(endpoint.schema);
  const lines = [
    `### ${endpoint.schema.title}`,
    '',
    `Resource: \`${resourceWritePath(resource)}\``,
    `Schema: \`${discoveryMountPath(resource.schemaPath)}\``,
    ...(operations
      ? [`Operations: ${operations.length > 0 ? operations.map((operation) => `\`${operation}\``).join(', ') : 'read-only'}.`]
      : []),
    ...(resource.examplePath ? [`${exampleLabel(resource)}: \`${discoveryMountPath(resource.examplePath)}\``] : ['Create example: none; use the provider UI or another supported operation.']),
    `Required fields: ${required.size > 0 ? [...required].map((fieldName) => `\`${fieldName}\``).join(', ') : 'none at the top level'}.`,
    `Optional fields: ${optional.length > 0 ? optional.map((fieldName) => `\`${fieldName}\``).join(', ') : 'none'}.`,
    ...renderValidationNotes(endpoint.schema),
    '',
    ...(fields.length > 0 ? ['Fields:', '', ...fields] : ['Fields: none. Write an empty JSON object.']),
    '',
  ];

  return lines;
}

// Schema and example files are materialized under the workspace /discovery
// root (see the `discovery${...}` paths in renderResourcesTs), so the docs must
// advertise that prefix rather than the live resource directory.
function discoveryMountPath(path) {
  return `/discovery${path}`;
}

function resourceWritePath(resource) {
  return /\.(?:json|md)$/u.test(resource.resourcePath)
    ? resource.resourcePath
    : `${resource.resourcePath}/<id>.json`;
}

function renderIdPattern(resource) {
  const writePath = resourceWritePath(resource);
  if (writePath === resource.resourcePath) {
    return `- \`${writePath}\`: exact file path.`;
  }
  if (resource.idPatternNote) {
    return `- \`${writePath}\`: \`${resource.idPatternSource}\`. ${resource.idPatternNote}`;
  }
  return resource.operations && !resource.operations.includes('create')
    ? `- \`${writePath}\`: \`${resource.idPatternSource}\`. Non-canonical filenames are not writeback routes for this resource.`
    : `- \`${writePath}\`: \`${resource.idPatternSource}\`. Filenames that do not match this pattern are treated as create drafts.`;
}

function resourceIdPatternCell(resource) {
  return resourceWritePath(resource) === resource.resourcePath
    ? 'exact file path'
    : `\`${escapeMarkdownTableCell(resource.idPatternSource)}\``;
}

function renderValidationNotes(schema) {
  const notes = [];
  const anyOfFields = describeRequiredBranches(schema.anyOf);
  if (anyOfFields.length > 0) {
    notes.push(`Validation: provide at least one of ${anyOfFields.join(', ')}.`);
  }
  if (schema.oneOf) {
    notes.push(`Validation: satisfy exactly one of ${schema.oneOf.length} allowed payload shapes.`);
  }
  return notes;
}

function describeRequiredBranches(branches) {
  if (!Array.isArray(branches)) {
    return [];
  }

  return branches.flatMap((branch) => {
    if (!Array.isArray(branch.required)) {
      return [];
    }
    return branch.required.map((fieldName) => {
      const nested = branch.properties?.[fieldName]?.required;
      if (Array.isArray(nested) && nested.length === 1) {
        return `\`${fieldName}.${nested[0]}\``;
      }
      return `\`${fieldName}\``;
    });
  });
}

function renderSchemaFields(schema, prefix = '') {
  const required = new Set(schema.required ?? []);
  const properties = schema.properties ?? {};
  const lines = [];

  for (const [fieldName, property] of Object.entries(properties)) {
    const path = prefix ? `${prefix}.${fieldName}` : fieldName;
    const status = required.has(fieldName) ? 'required' : 'optional';
    const description = property.description ?? 'No description provided.';
    lines.push(`- \`${path}\` (${status}, ${describeSchemaType(property)}) - ${description}${describeEnum(property)}`);

    if (hasSchemaType(property, 'object') && property.properties) {
      lines.push(...renderSchemaFields(property, path));
    }

    if (hasSchemaType(property, 'array') && hasSchemaType(property.items, 'object') && property.items.properties) {
      lines.push(...renderSchemaFields(property.items, `${path}[]`));
    }
  }

  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    lines.push(`- additional properties (optional, ${describeSchemaType(schema.additionalProperties)}) - ${schema.additionalProperties.description ?? 'Provider-specific writable fields.'}`);
  }

  return lines;
}

function describeSchemaType(schema) {
  if (Array.isArray(schema.type)) {
    return schema.type.join(' or ');
  }
  if (schema.type) {
    return schema.format ? `${schema.type}, ${schema.format}` : schema.type;
  }
  if (schema.enum) {
    return 'enum';
  }
  if (schema.oneOf) {
    return `one of ${[...new Set(schema.oneOf.map(describeSchemaType))].join(', ')}`;
  }
  if (schema.anyOf) {
    return `any of ${schema.anyOf.map(describeSchemaType).join(', ')}`;
  }
  return 'value';
}

function describeEnum(schema) {
  return Array.isArray(schema.enum) ? ` Allowed values: ${schema.enum.map((value) => `\`${value}\``).join(', ')}.` : '';
}

function renderResourcesTs(adapter) {
  const resources = adapter.resources;
  const lines = [
    'export interface AdapterResourceConfig {',
    '  readonly name: string;',
    '  readonly path: string;',
    ...(resources.some((resource) => resource.readPath !== undefined) ? ['  readonly readPath?: string;'] : []),
    ...(adapter.multiSegmentParams ? ['  readonly multiSegmentParams?: readonly string[];'] : []),
    '  readonly pathPattern: RegExp;',
    '  readonly idPattern: RegExp;',
    '  readonly schema: string;',
    '  readonly createExample?: string;',
    '  readonly operations?: readonly AdapterResourceOperation[];',
    '}',
    '',
    'export type AdapterResourceOperation = "create" | "update" | "delete";',
    '',
    'export const resources = [',
    ...resources.map((resource) => [
      '  {',
      `    name: ${JSON.stringify(resource.name)},`,
      `    path: ${JSON.stringify(resource.resourcePath)},`,
      ...(resource.readPath !== undefined ? [`    readPath: ${JSON.stringify(resource.readPath)},`] : []),
      ...(adapter.multiSegmentParams?.some((name) => resource.resourcePath.includes(`{${name}}`))
        ? [`    multiSegmentParams: ${JSON.stringify(adapter.multiSegmentParams.filter((name) => resource.resourcePath.includes(`{${name}}`)))},`]
        : []),
      `    pathPattern: ${resource.pathPatternLiteral},`,
      `    idPattern: ${resource.idPatternLiteral},`,
      `    schema: ${JSON.stringify(`discovery${resource.schemaPath}`)},`,
      ...(resource.examplePath ? [`    createExample: ${JSON.stringify(`discovery${resource.examplePath}`)},`] : []),
      ...(resource.operations ? [`    operations: ${JSON.stringify(resource.operations)},`] : []),
      '  },',
    ].join('\n')),
    '] as const satisfies readonly AdapterResourceConfig[];',
    '',
    'export function findResourceByPath(path: string): AdapterResourceConfig | undefined {',
    '  const normalizedPath = path.endsWith(".json") ? path : path.replace(/\\/$/, "");',
    '  return resources.find((resource) => resource.pathPattern.test(normalizedPath));',
    '}',
    '',
  ];

  return lines.join('\n');
}

function hasSchemaType(schema, type) {
  return Array.isArray(schema?.type) ? schema.type.includes(type) : schema?.type === type;
}
