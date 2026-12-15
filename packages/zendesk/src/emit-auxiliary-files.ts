import {
  EMIT_AUXILIARY_JSON_CONTENT_TYPE,
  type AuxiliaryEmitterClient,
  type EmitAuxiliaryFilesResult,
} from '@relayfile/adapter-core';

import {
  computeZendeskPath,
  namespaceZendeskPath,
  mapZendeskPathReferences,
  zendeskByIdAliasPath,
  zendeskResourceIndexPath,
  zendeskRootIndexPath,
  zendeskTicketByAssigneeAliasPath,
  zendeskTicketByCreatorAliasPath,
  zendeskTicketByPriorityAliasPath,
  zendeskTicketByStateAliasPath,
  type ZendeskPathObjectType,
} from './path-mapper.js';

/**
 * A Zendesk record as Cloud's sync hands it over: the flat provider payload
 * (Nango stringifies `id`), optionally still carrying `_nango_metadata`, or a
 * webhook envelope whose provider fields sit under `payload`.
 */
export type ZendeskAuxiliaryRecord = Record<string, unknown>;

/**
 * Each `_index.json` keeps at most this many rows: the most recently updated
 * records. A full mirror of a large Zendesk account would otherwise rewrite an
 * ever-growing index on every sync page (quadratic in the backfill). Records
 * past the cap stay reachable through their canonical path and `by-*` aliases.
 */
export const ZENDESK_INDEX_MAX_ROWS = 5000;

export interface EmitZendeskAuxiliaryFilesInput {
  workspaceId: string;
  /** Upstream connection id for a named mount; omitted for the default mount. */
  connectionNamespace?: string | undefined;
  tickets?: readonly ZendeskAuxiliaryRecord[];
  users?: readonly ZendeskAuxiliaryRecord[];
  organizations?: readonly ZendeskAuxiliaryRecord[];
  /** Override {@link ZENDESK_INDEX_MAX_ROWS}; values below 1 are ignored. */
  maxIndexRows?: number;
}

/** Row shape of `/zendesk/<resource>/_index.json`. */
export interface ZendeskIndexRow {
  id: string;
  title: string;
  updated: string;
  canonicalPath: string;
  [field: string]: unknown;
}

/**
 * Alias files are minimal pointers, and only tickets have them: readers follow
 * `canonicalPath`. Users and organizations get no aliases, because their
 * canonical `<id>.json` already is the id lookup. Ticket records carry
 * customer data, so aliases never copy the record body. Ticket pointers also
 * carry the bucket keys (`status`, `priority`, `assignee_id`, `requester_id`)
 * so a later sync can find and remove stale aliases for a record that is no
 * longer in the index.
 */
export interface ZendeskAliasPointer {
  id: string;
  canonicalPath: string;
  title: string;
  [bucketKey: string]: unknown;
}

interface CollectionSpec {
  objectType: ZendeskPathObjectType;
  title: (record: ZendeskAuxiliaryRecord, id: string) => string;
  indexExtras: (record: ZendeskAuxiliaryRecord) => Record<string, unknown>;
  /** Fields an alias path depends on; copied into every pointer. */
  bucketKeys: readonly string[];
  /** Alias paths for a record, derived from its index row or pointer. */
  aliasPaths: (row: { id: string } & Record<string, unknown>) => string[];
  /**
   * Whether the collection keeps a `by-id` pointer. Only tickets do: their
   * grouped aliases need the prior keys of a record past the index cap, and the
   * `by-id` pointer is where those keys live. Users and organizations have no
   * grouped aliases, and their canonical `<id>.json` already is the id lookup.
   */
  anchored: boolean;
}

const TICKET_SPEC: CollectionSpec = {
  objectType: 'ticket',
  title: (record, id) => readString(record.subject) ?? readString(record.raw_subject) ?? `Ticket ${id}`,
  indexExtras: (record) =>
    compactObject({
      status: readString(record.status),
      priority: readString(record.priority),
      type: readString(record.type),
      assignee_id: readRef(record, 'assignee'),
      requester_id: readRef(record, 'requester'),
      organization_id: readRef(record, 'organization'),
      group_id: readRef(record, 'group'),
      tags: readStringArray(record.tags),
    }),
  bucketKeys: ['status', 'priority', 'assignee_id', 'requester_id'],
  aliasPaths: (row) => {
    const paths = [
      zendeskByIdAliasPath('ticket', row.id),
      zendeskTicketByStateAliasPath(asString(row.status), row.id),
      zendeskTicketByAssigneeAliasPath(asString(row.assignee_id), row.id),
      zendeskTicketByPriorityAliasPath(asString(row.priority), row.id),
    ];
    const requesterId = asString(row.requester_id);
    if (requesterId) paths.push(zendeskTicketByCreatorAliasPath(requesterId, row.id));
    return paths;
  },
  anchored: true,
};

const USER_SPEC: CollectionSpec = {
  objectType: 'user',
  title: (record, id) => readString(record.name) ?? readString(record.email) ?? `User ${id}`,
  indexExtras: (record) =>
    compactObject({
      email: readString(record.email),
      role: readString(record.role),
      organization_id: readRef(record, 'organization'),
      active: typeof record.active === 'boolean' ? record.active : undefined,
    }),
  bucketKeys: [],
  aliasPaths: () => [],
  anchored: false,
};

const ORGANIZATION_SPEC: CollectionSpec = {
  objectType: 'organization',
  title: (record, id) => readString(record.name) ?? `Organization ${id}`,
  indexExtras: (record) => compactObject({ domain_names: readStringArray(record.domain_names) }),
  bucketKeys: [],
  aliasPaths: () => [],
  anchored: false,
};

/**
 * Emit the Zendesk `_index.json` files and `by-*` pointer aliases for a sync
 * batch. Canonical records are written by the caller; this only maintains the
 * auxiliary tree around them.
 *
 * Each index is read, merged with the batch, rewritten sorted by `updated`
 * descending, and capped at {@link ZENDESK_INDEX_MAX_ROWS} rows. When a ticket's status, assignee, requester or priority changes,
 * the alias under the old bucket is removed. A deleted record (`_deleted: true`
 * or Nango `last_action: DELETED`) drops its index row and aliases.
 */
export async function emitZendeskAuxiliaryFiles(
  client: AuxiliaryEmitterClient,
  input: EmitZendeskAuxiliaryFilesInput,
): Promise<EmitAuxiliaryFilesResult> {
  if (input.connectionNamespace !== undefined) {
    const enc = (path: string) => namespaceZendeskPath(path, input.connectionNamespace);
    const scoped: AuxiliaryEmitterClient = {
      writeFile: (file) => client.writeFile({ ...file, path: enc(file.path), content: `${JSON.stringify(mapZendeskPathReferences(JSON.parse(file.content), enc), null, 2)}\n` }),
      ...(client.readFile ? { readFile: (file: { workspaceId: string; path: string }) => client.readFile!({ ...file, path: enc(file.path) }) } : {}),
      ...(client.deleteFile ? { deleteFile: (file: { workspaceId: string; path: string }) => client.deleteFile!({ ...file, path: enc(file.path) }) } : {}),
    };
    const result = await emitZendeskAuxiliaryFiles(scoped, { ...input, connectionNamespace: undefined });
    return { ...result, errors: result.errors.map((error) => ({ ...error, path: enc(error.path) })) };
  }
  const aggregate: EmitAuxiliaryFilesResult = { written: 0, deleted: 0, errors: [] };

  const maxRows =
    typeof input.maxIndexRows === 'number' && input.maxIndexRows >= 1
      ? Math.floor(input.maxIndexRows)
      : ZENDESK_INDEX_MAX_ROWS;
  const present = new Set<ZendeskPathObjectType>();
  for (const [spec, records] of [
    [TICKET_SPEC, input.tickets],
    [USER_SPEC, input.users],
    [ORGANIZATION_SPEC, input.organizations],
  ] as const) {
    if (await emitCollection(client, input.workspaceId, spec, records ?? [], maxRows, aggregate)) {
      present.add(spec.objectType);
    }
  }
  await mergeRootIndex(client, input.workspaceId, present, aggregate);

  return aggregate;
}

/** Build the index row for one record, or `null` when it has no usable id. */
export function zendeskIndexRow(
  objectType: ZendeskPathObjectType,
  record: ZendeskAuxiliaryRecord,
  fallbackUpdated?: string,
): ZendeskIndexRow | null {
  const spec = specFor(objectType);
  const fields = unwrap(record);
  const id = readId(fields.id) ?? readId(record.objectId);
  if (!id) return null;
  return {
    id,
    title: spec.title(fields, id),
    updated:
      readString(fields.updated_at) ??
      readString(fields.created_at) ??
      fallbackUpdated ??
      new Date().toISOString(),
    canonicalPath: computeZendeskPath(objectType, id),
    ...spec.indexExtras(fields),
  };
}

/** Every alias path the emitter writes for an index row. */
export function zendeskAliasPaths(objectType: ZendeskPathObjectType, row: ZendeskIndexRow): string[] {
  return specFor(objectType).aliasPaths(row);
}

function specFor(objectType: ZendeskPathObjectType): CollectionSpec {
  switch (objectType) {
    case 'ticket':
      return TICKET_SPEC;
    case 'user':
      return USER_SPEC;
    case 'organization':
      return ORGANIZATION_SPEC;
  }
}

async function emitCollection(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  spec: CollectionSpec,
  records: readonly ZendeskAuxiliaryRecord[],
  maxRows: number,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<boolean> {
  // A collection with no records in this batch is left alone. Writing an
  // empty index here could overwrite one a concurrent sync call just created.
  if (records.length === 0) return false;
  const indexPath = zendeskResourceIndexPath(spec.objectType);
  const existing = await readIndex(client, workspaceId, indexPath, aggregate);
  const rows = new Map(existing.rows.map((row) => [row.id, row]));

  for (const record of records) {
    const fields = unwrap(record);
    const id = readId(fields.id) ?? readId(record.objectId);
    if (!id) continue;

    const anchorPath = spec.anchored ? zendeskByIdAliasPath(spec.objectType, id) : null;
    // The index row is the cheap source of the prior alias keys. A ticket
    // past the index cap (or lost to a concurrent index write) falls back to
    // its by-id pointer, which carries the same keys.
    const indexed = rows.get(id);
    let prior: ({ id: string } & Record<string, unknown>) | null = indexed ?? null;
    if (!indexed && anchorPath) {
      const pointer = await readPointer(client, workspaceId, anchorPath, aggregate);
      // An unreadable pointer may hold the only record of the old buckets.
      // Leave this record untouched so a later sync can still clean them up.
      if (pointer.state === 'unreadable') continue;
      prior = pointer.state === 'read' ? pointer.pointer : null;
    }
    const previousAliases = prior ? spec.aliasPaths({ ...prior, id }) : [];

    if (isDeleted(record)) {
      // Remove the grouped aliases first. The by-id pointer keeps their keys,
      // so it is deleted only once they are all gone.
      const grouped = previousAliases.filter((alias) => alias !== anchorPath);
      rows.delete(id);
      if (await deleteAll(client, workspaceId, grouped, aggregate) && anchorPath) {
        await safeDelete(client, workspaceId, anchorPath, aggregate);
      }
      continue;
    }

    const row = zendeskIndexRow(spec.objectType, record, asString(prior?.updated));
    if (!row) continue;

    const currentAliases = new Set(spec.aliasPaths(row));
    const stale = previousAliases.filter((alias) => !currentAliases.has(alias));
    const cleaned = await deleteAll(client, workspaceId, stale, aggregate);
    // When an old alias could not be removed, keep the old keys in the index
    // row and the by-id pointer so the next sync retries that cleanup.
    if (cleaned) rows.set(id, row);

    const pointer: ZendeskAliasPointer = {
      id: row.id,
      canonicalPath: row.canonicalPath,
      title: row.title,
      ...compactObject(Object.fromEntries(spec.bucketKeys.map((key) => [key, row[key]]))),
    };
    const body = `${JSON.stringify(pointer, null, 2)}\n`;
    for (const alias of currentAliases) {
      if (!cleaned && alias === anchorPath) continue;
      await safeWrite(client, workspaceId, alias, body, aggregate);
    }
  }

  // Rewriting an index we could not read would replace every row with only
  // this batch. Keep the stored index; its error is already reported, and the
  // next successful page brings the batch's rows back in.
  // Not confirmed to exist, so the root index must not link to it.
  if (existing.state === 'unreadable') return false;

  const sorted = [...rows.values()]
    .sort((left, right) => right.updated.localeCompare(left.updated) || left.id.localeCompare(right.id))
    .slice(0, maxRows);
  const errorsBefore = aggregate.errors.length;
  await safeWrite(client, workspaceId, indexPath, `${JSON.stringify(sorted, null, 2)}\n`, aggregate);
  return aggregate.errors.length === errorsBefore;
}

const ROOT_ROWS: Readonly<Record<ZendeskPathObjectType, { id: string; title: string }>> = {
  ticket: { id: 'tickets', title: 'Tickets' },
  user: { id: 'users', title: 'Users' },
  organization: { id: 'organizations', title: 'Organizations' },
};

/**
 * Add a root row for each collection whose index this call read or wrote, so
 * `/zendesk/_index.json` never links to a missing index. Rows are only ever
 * added: a row lost to a concurrent root write comes back on that
 * collection's next sync, and no records are lost meanwhile.
 */
async function mergeRootIndex(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  present: ReadonlySet<ZendeskPathObjectType>,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<void> {
  if (present.size === 0) return;
  const path = zendeskRootIndexPath();
  const existing = await readJsonArray(client, workspaceId, path, aggregate);
  if (existing === null) return;
  const rows = new Map<string, Record<string, unknown>>();
  for (const row of existing ?? []) {
    if (isRecord(row) && typeof row.id === 'string') rows.set(row.id, row);
  }
  let changed = false;
  for (const objectType of ['ticket', 'user', 'organization'] as const) {
    const root = ROOT_ROWS[objectType];
    if (!present.has(objectType) || rows.has(root.id)) continue;
    rows.set(root.id, { ...root, canonicalPath: zendeskResourceIndexPath(objectType) });
    changed = true;
  }
  if (!changed) return;
  const order = ['tickets', 'users', 'organizations'];
  const sorted = [...rows.values()].sort(
    (left, right) => order.indexOf(String(left.id)) - order.indexOf(String(right.id)),
  );
  await safeWrite(client, workspaceId, path, `${JSON.stringify(sorted, null, 2)}\n`, aggregate);
}

type PointerReadResult =
  | { state: 'read'; pointer: { id: string } & Record<string, unknown> }
  | { state: 'missing' }
  | { state: 'unreadable' };

async function readPointer(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  path: string,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<PointerReadResult> {
  // A client that cannot read has no prior keys to recover, and a malformed
  // pointer is replaced by a valid one; only a failed read is worth retrying.
  if (!client.readFile) return { state: 'missing' };
  let content: string;
  try {
    const existing = await client.readFile({ workspaceId, path });
    if (!existing) return { state: 'missing' };
    content = existing.content;
  } catch (error) {
    if (readStatus(error) === 404) return { state: 'missing' };
    aggregate.errors.push({ path, error: String(error) });
    return { state: 'unreadable' };
  }
  try {
    const parsed = JSON.parse(content) as unknown;
    if (isRecord(parsed) && typeof parsed.id === 'string') {
      return { state: 'read', pointer: parsed as { id: string } & Record<string, unknown> };
    }
  } catch {
    // Malformed: fall through and let this sync write a valid pointer.
  }
  return { state: 'missing' };
}

/** Delete every path; true only when each delete succeeded. */
async function deleteAll(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  paths: readonly string[],
  aggregate: EmitAuxiliaryFilesResult,
): Promise<boolean> {
  const errorsBefore = aggregate.errors.length;
  for (const path of new Set(paths)) {
    await safeDelete(client, workspaceId, path, aggregate);
  }
  return aggregate.errors.length === errorsBefore;
}

type IndexReadResult =
  | { state: 'read'; rows: ZendeskIndexRow[] }
  | { state: 'missing'; rows: [] }
  | { state: 'unreadable'; rows: [] };

async function readIndex(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  path: string,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<IndexReadResult> {
  const rows = await readJsonArray(client, workspaceId, path, aggregate);
  if (rows === null) return { state: 'unreadable', rows: [] };
  if (rows === undefined) return { state: 'missing', rows: [] };
  return { state: 'read', rows: rows.filter(isIndexRow) };
}

/**
 * Read a JSON array file: the array, `undefined` when it is confirmed missing,
 * or `null` (with the error reported) when it cannot be read safely.
 */
async function readJsonArray(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  path: string,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<unknown[] | undefined | null> {
  if (!client.readFile) {
    aggregate.errors.push({ path, error: 'readFile not supported by client; index not reconciled' });
    return null;
  }
  try {
    const existing = await client.readFile({ workspaceId, path });
    if (!existing) return undefined;
    const parsed = JSON.parse(existing.content) as unknown;
    if (!Array.isArray(parsed)) {
      aggregate.errors.push({ path, error: 'index is not a JSON array' });
      return null;
    }
    return parsed;
  } catch (error) {
    if (readStatus(error) === 404) return undefined;
    aggregate.errors.push({ path, error: String(error) });
    return null;
  }
}

async function safeWrite(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  path: string,
  content: string,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<void> {
  try {
    await client.writeFile({ workspaceId, path, content, contentType: EMIT_AUXILIARY_JSON_CONTENT_TYPE });
    aggregate.written += 1;
  } catch (error) {
    aggregate.errors.push({ path, error: String(error) });
  }
}

async function safeDelete(
  client: AuxiliaryEmitterClient,
  workspaceId: string,
  path: string,
  aggregate: EmitAuxiliaryFilesResult,
): Promise<void> {
  if (!client.deleteFile) {
    aggregate.errors.push({ path, error: 'deleteFile not supported by client' });
    return;
  }
  try {
    await client.deleteFile({ workspaceId, path });
    aggregate.deleted += 1;
  } catch (error) {
    if (readStatus(error) === 404) {
      aggregate.deleted += 1;
    } else {
      aggregate.errors.push({ path, error: String(error) });
    }
  }
}

function unwrap(record: ZendeskAuxiliaryRecord): ZendeskAuxiliaryRecord {
  return isRecord(record.payload) && 'objectType' in record ? record.payload : record;
}

function isDeleted(record: ZendeskAuxiliaryRecord): boolean {
  if (record._deleted === true || record.deleted === true) return true;
  const metadata = record._nango_metadata;
  if (!isRecord(metadata)) return false;
  const lastAction = typeof metadata.last_action === 'string' ? metadata.last_action.toLowerCase() : '';
  return lastAction === 'deleted' || typeof metadata.deleted_at === 'string';
}

function readId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return readString(value);
}

/**
 * Read a reference id from `<name>_id`, or from a nested `<name>: { id }`
 * object as webhook payloads carry it.
 */
function readRef(record: ZendeskAuxiliaryRecord, name: string): string | undefined {
  const flat = readId(record[`${name}_id`]);
  if (flat) return flat;
  const nested = record[name];
  return isRecord(nested) ? readId(nested.id) : undefined;
}

function readString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function asString(value: unknown): string | undefined {
  return readId(value);
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((entry): entry is string => typeof entry === 'string');
  return strings.length > 0 ? strings : undefined;
}

function compactObject(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIndexRow(value: unknown): value is ZendeskIndexRow {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.updated === 'string' &&
    typeof value.canonicalPath === 'string'
  );
}

function readStatus(error: unknown): number | undefined {
  return isRecord(error) && typeof error.status === 'number' ? error.status : undefined;
}
