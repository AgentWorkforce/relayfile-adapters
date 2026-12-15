import { slugifyAlias } from '@relayfile/adapter-core';

export const ZENDESK_PATH_ROOT = '/zendesk';

export const ZENDESK_OBJECT_TYPES = [
  'organization',
  'ticket',
  'user',
] as const;

export type ZendeskPathObjectType = (typeof ZENDESK_OBJECT_TYPES)[number];

const OBJECT_TYPE_ALIASES: Readonly<Record<string, ZendeskPathObjectType>> = {
  organization: 'organization',
  organizations: 'organization',
  zendeskorganization: 'organization',
  ticket: 'ticket',
  tickets: 'ticket',
  zendeskticket: 'ticket',
  user: 'user',
  users: 'user',
  zendeskuser: 'user',
};

const NANGO_MODEL_MAP: Readonly<Record<string, ZendeskPathObjectType>> = {
  ZendeskOrganization: 'organization',
  ZendeskTicket: 'ticket',
  ZendeskUser: 'user',
};

function assertNonEmptySegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Zendesk ${label} must be a non-empty string`);
  }
  return trimmed;
}

export function encodeZendeskPathSegment(value: string): string {
  return encodeURIComponent(assertNonEmptySegment(value, 'path segment'));
}

function titleSegmentWithId(_title: string | undefined, id: string): string {
  return encodeZendeskPathSegment(id);
}

export function normalizeZendeskObjectType(objectType: string): ZendeskPathObjectType {
  const normalized = objectType.trim().toLowerCase();
  // Own keys only: an inherited key such as `toString` or `__proto__` must be
  // rejected, not resolved to a prototype member.
  const mapped = Object.hasOwn(OBJECT_TYPE_ALIASES, normalized) ? OBJECT_TYPE_ALIASES[normalized] : undefined;
  if (!mapped) {
    throw new Error(`Unsupported Zendesk object type: ${objectType}`);
  }
  return mapped;
}

export function tryNormalizeZendeskObjectType(objectType: string): ZendeskPathObjectType | undefined {
  try {
    return normalizeZendeskObjectType(objectType);
  } catch {
    return undefined;
  }
}

export function normalizeNangoZendeskModel(model: string): ZendeskPathObjectType {
  const direct = Object.hasOwn(NANGO_MODEL_MAP, model) ? NANGO_MODEL_MAP[model] : undefined;
  if (direct) return direct;
  return normalizeZendeskObjectType(model);
}

export function zendeskTicketPath(ticketId: string, subject?: string): string {
  return `${ZENDESK_PATH_ROOT}/tickets/${titleSegmentWithId(subject, ticketId)}.json`;
}

export function zendeskUserPath(userId: string): string {
  return `${ZENDESK_PATH_ROOT}/users/${encodeZendeskPathSegment(userId)}.json`;
}

export function zendeskOrganizationPath(organizationId: string): string {
  return `${ZENDESK_PATH_ROOT}/organizations/${encodeZendeskPathSegment(organizationId)}.json`;
}

export function computeZendeskPath(objectType: string, objectId: string, title?: string): string {
  const normalizedType = normalizeZendeskObjectType(objectType);
  const normalizedId = assertNonEmptySegment(objectId, 'object id');

  switch (normalizedType) {
    case 'ticket':
      return zendeskTicketPath(normalizedId, title);
    case 'user':
      return zendeskUserPath(normalizedId);
    case 'organization':
      return zendeskOrganizationPath(normalizedId);
  }
}

/** Resource directory for each Zendesk object type. */
export const ZENDESK_RESOURCE_DIRECTORIES: Readonly<Record<ZendeskPathObjectType, string>> = {
  ticket: 'tickets',
  user: 'users',
  organization: 'organizations',
};

/** Bucket used under `by-assignee/` for tickets with no assignee. */
export const ZENDESK_UNASSIGNED_BUCKET = 'unassigned';
/** Bucket used under `by-priority/` for tickets with no priority set. */
export const ZENDESK_NO_PRIORITY_BUCKET = 'no-priority';
/** Bucket used under `by-state/` for tickets whose status is missing. */
export const ZENDESK_UNKNOWN_STATE_BUCKET = 'unknown';

function resourceRoot(objectType: string): string {
  return `${ZENDESK_PATH_ROOT}/${ZENDESK_RESOURCE_DIRECTORIES[normalizeZendeskObjectType(objectType)]}`;
}

/** `/zendesk/_index.json`: enumerates the Zendesk resource roots. */
export function zendeskRootIndexPath(): string {
  return `${ZENDESK_PATH_ROOT}/_index.json`;
}

/** `/zendesk/<resource>/_index.json` for a ticket, user or organization. */
export function zendeskResourceIndexPath(objectType: string): string {
  return `${resourceRoot(objectType)}/_index.json`;
}

/**
 * `/zendesk/<resource>/by-id/<id>.json`: a pointer to the canonical record.
 * The emitter writes it for tickets only; users and organizations have no aliases.
 */
export function zendeskByIdAliasPath(objectType: string, objectId: string): string {
  return `${resourceRoot(objectType)}/by-id/${encodeZendeskPathSegment(objectId)}.json`;
}

function bucketSegment(value: string | number | null | undefined, fallback: string): string {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  if (!raw) return fallback;
  const slug = slugifyAlias(raw);
  return slug === 'untitled' ? fallback : slug;
}

/** `/zendesk/tickets/by-state/<status>/<ticketId>.json`. */
export function zendeskTicketByStateAliasPath(status: string | null | undefined, ticketId: string): string {
  return `${ZENDESK_PATH_ROOT}/tickets/by-state/${bucketSegment(status, ZENDESK_UNKNOWN_STATE_BUCKET)}/${encodeZendeskPathSegment(ticketId)}.json`;
}

/** `/zendesk/tickets/by-assignee/<assigneeId|unassigned>/<ticketId>.json`. */
export function zendeskTicketByAssigneeAliasPath(
  assigneeId: string | number | null | undefined,
  ticketId: string,
): string {
  return `${ZENDESK_PATH_ROOT}/tickets/by-assignee/${bucketSegment(assigneeId, ZENDESK_UNASSIGNED_BUCKET)}/${encodeZendeskPathSegment(ticketId)}.json`;
}

/**
 * `/zendesk/tickets/by-creator/<requesterId>/<ticketId>.json`. Zendesk's
 * requester is the person the ticket was opened for, so it is the creator
 * bucket; tickets with no requester are not aliased here.
 */
export function zendeskTicketByCreatorAliasPath(requesterId: string | number, ticketId: string): string {
  return `${ZENDESK_PATH_ROOT}/tickets/by-creator/${encodeZendeskPathSegment(String(requesterId))}/${encodeZendeskPathSegment(ticketId)}.json`;
}

/** `/zendesk/tickets/by-priority/<priority|no-priority>/<ticketId>.json`. */
export function zendeskTicketByPriorityAliasPath(priority: string | null | undefined, ticketId: string): string {
  return `${ZENDESK_PATH_ROOT}/tickets/by-priority/${bucketSegment(priority, ZENDESK_NO_PRIORITY_BUCKET)}/${encodeZendeskPathSegment(ticketId)}.json`;
}

/** Named connections live below a reserved directory; omitted ids preserve the default mount. */
export function namespaceZendeskPath(path: string, connectionId?: string | null): string {
  if (connectionId == null) return path;
  if (!connectionId.trim() || connectionId === '.' || connectionId === '..') throw new Error('Invalid Zendesk connection namespace');
  const root = `${ZENDESK_PATH_ROOT}/connections/${encodeURIComponent(connectionId)}`;
  if (path === root || path.startsWith(`${root}/`)) return path;
  if (path === ZENDESK_PATH_ROOT) return root;
  if (path.startsWith(`${ZENDESK_PATH_ROOT}/`)) return root + path.slice(ZENDESK_PATH_ROOT.length);
  return path;
}

/** Recover the logical provider path and the exact connection for writeback routing. */
export function parseZendeskConnectionPath(path: string): { path: string; connectionId?: string } {
  const match = /^\/zendesk\/connections\/([^/]+)(\/.*)?$/u.exec(path);
  if (!match) return { path };
  return { path: ZENDESK_PATH_ROOT + (match[2] ?? ''), connectionId: decodeURIComponent(match[1]!) };
}

/** Rewrite adapter-owned references without changing customer text or arbitrary string fields. */
export function mapZendeskPathReferences(value: unknown, mapPath: (path: string) => string): unknown {
  if (Array.isArray(value)) return value.map((entry) => mapZendeskPathReferences(entry, mapPath));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key, key === 'canonicalPath' && typeof entry === 'string' ? mapPath(entry) : mapZendeskPathReferences(entry, mapPath),
  ]));
}
