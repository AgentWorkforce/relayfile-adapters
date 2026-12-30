/**
 * Reads for consumers that confirm an event against Linear: an agent session
 * and an issue's delegation, each with the authenticated app user (`viewer`)
 * in the same request, so one call answers "is this ours, and is it live?".
 *
 * Each query has a pure parser that turns Linear's GraphQL response into a
 * small typed result. A parser never throws: a response it cannot read is
 * `{ ok: false }`, with Linear's error codes when there are any, so the caller
 * can tell a rate limit from a refusal.
 */
import { LINEAR_ISSUE_FIELDS } from './queries.js';

/** How many recent activities the session read returns (newest last). */
export const LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT = 20;
/** How many replies to the session's root comment the session read returns. */
export const LINEAR_AGENT_SESSION_READ_REPLY_COUNT = 50;
/** `labels(first: 20)` in `LINEAR_ISSUE_FIELDS`: a full page may be truncated. */
const ISSUE_LABEL_PAGE_SIZE = 20;

const CONFIRMATION_ISSUE_FIELDS = `
${LINEAR_ISSUE_FIELDS}
        delegate {
          id
        }
`;

const CONFIRMATION_COMMENT_FIELDS = `
          id
          body
          createdAt
          user {
            id
            name
          }
`;

/** An agent session, its issue and delegate, its comment thread and its recent activities, with the viewer. */
export const LINEAR_GET_AGENT_SESSION_QUERY = `
  query GetAgentSession($id: String!) {
    viewer {
      id
    }
    agentSession(id: $id) {
      id
      status
      createdAt
      updatedAt
      appUser {
        id
      }
      issue {
${CONFIRMATION_ISSUE_FIELDS}
      }
      comment {
${CONFIRMATION_COMMENT_FIELDS}
        children(first: ${LINEAR_AGENT_SESSION_READ_REPLY_COUNT}) {
          nodes {
${CONFIRMATION_COMMENT_FIELDS}
          }
        }
      }
      activities(last: ${LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT}) {
        nodes {
          id
          createdAt
          signal
          content {
            __typename
            ... on AgentActivityPromptContent {
              body
            }
          }
        }
      }
    }
  }
`;

/** An issue with its assignee and agent delegate, with the viewer. */
export const LINEAR_GET_ISSUE_DELEGATION_QUERY = `
  query GetIssueDelegation($id: String!) {
    viewer {
      id
    }
    issue(id: $id) {
${CONFIRMATION_ISSUE_FIELDS}
    }
  }
`;

export interface LinearConfirmedIssue {
  id: string;
  identifier?: string;
  title: string;
  description: string;
  url?: string;
  team?: { id?: string; key?: string; name?: string };
  project?: { id?: string; name?: string };
  labels: string[];
  /** The label page was full, so there may be more labels than listed. */
  labelsTruncated?: true;
  assigneeId?: string;
  delegateId?: string;
}

export interface LinearConfirmedComment {
  id: string;
  body: string;
  createdAt?: string;
  userId?: string;
  userName?: string;
}

export interface LinearConfirmedActivity {
  id: string;
  createdAt?: string;
  /** For example `stop`, on a user prompt that asks the agent to stop. */
  signal?: string;
  /** The content's GraphQL type, for example `AgentActivityPromptContent`. */
  type?: string;
  /** The prompt's Markdown, for a prompt activity. */
  body?: string;
}

export interface LinearConfirmedAgentSession {
  id: string;
  /** `pending`, `active`, `awaitingInput`, `stopping`, `complete`, `error` or `stale`. */
  status: string;
  createdAt?: string;
  updatedAt?: string;
  appUserId?: string;
  issue?: LinearConfirmedIssue;
  comment?: LinearConfirmedComment;
  replies: LinearConfirmedComment[];
  /** Oldest first, at most LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT. */
  activities: LinearConfirmedActivity[];
}

export type LinearReadFailure = {
  ok: false;
  /** Linear's GraphQL error codes (`extensions.code`), when it gave any. */
  errorCodes: string[];
  /** The response had no data, or data the parser could not read. */
  reason: 'graphql_errors' | 'malformed';
};

export type LinearAgentSessionRead =
  | { ok: true; viewerId: string; session: LinearConfirmedAgentSession | null }
  | LinearReadFailure;

export type LinearIssueDelegationRead =
  | { ok: true; viewerId: string; issue: LinearConfirmedIssue | null }
  | LinearReadFailure;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function nodes(connection: unknown): Record<string, unknown>[] {
  const list = record(connection)?.nodes;
  return Array.isArray(list) ? list.map(record).filter((node): node is Record<string, unknown> => node !== undefined) : [];
}

function errorCodes(response: Record<string, unknown> | undefined): string[] {
  const errors = response?.errors;
  if (!Array.isArray(errors)) return [];
  return errors
    .map((error) => text(record(record(error)?.extensions)?.code))
    .filter((code): code is string => code !== undefined);
}

function failure(response: Record<string, unknown> | undefined): LinearReadFailure {
  return Array.isArray(response?.errors) && response!.errors.length > 0
    ? { ok: false, errorCodes: errorCodes(response), reason: 'graphql_errors' }
    : { ok: false, errorCodes: [], reason: 'malformed' };
}

function parseIssue(value: unknown): LinearConfirmedIssue | undefined {
  const issue = record(value);
  const id = text(issue?.id);
  const title = text(issue?.title);
  if (!issue || !id || !title) return undefined;
  const team = record(issue.team);
  const project = record(issue.project);
  const labelNodes = nodes(issue.labels);
  return {
    id,
    ...(text(issue.identifier) ? { identifier: text(issue.identifier)! } : {}),
    title,
    description: typeof issue.description === 'string' ? issue.description : '',
    ...(text(issue.url) ? { url: text(issue.url)! } : {}),
    ...(team ? { team: { ...(text(team.id) ? { id: text(team.id)! } : {}), ...(text(team.key) ? { key: text(team.key)! } : {}),
      ...(text(team.name) ? { name: text(team.name)! } : {}) } } : {}),
    ...(project ? { project: { ...(text(project.id) ? { id: text(project.id)! } : {}), ...(text(project.name) ? { name: text(project.name)! } : {}) } } : {}),
    labels: labelNodes.map((label) => text(label.name)).filter((name): name is string => name !== undefined),
    ...(labelNodes.length >= ISSUE_LABEL_PAGE_SIZE ? { labelsTruncated: true as const } : {}),
    ...(text(record(issue.assignee)?.id) ? { assigneeId: text(record(issue.assignee)!.id)! } : {}),
    ...(text(record(issue.delegate)?.id) ? { delegateId: text(record(issue.delegate)!.id)! } : {}),
  };
}

function parseComment(value: unknown): LinearConfirmedComment | undefined {
  const comment = record(value);
  const id = text(comment?.id);
  if (!comment || !id || typeof comment.body !== 'string') return undefined;
  const user = record(comment.user);
  return {
    id,
    body: comment.body,
    ...(text(comment.createdAt) ? { createdAt: text(comment.createdAt)! } : {}),
    ...(text(user?.id) ? { userId: text(user!.id)! } : {}),
    ...(text(user?.name) ? { userName: text(user!.name)! } : {}),
  };
}

function parseActivity(value: Record<string, unknown>): LinearConfirmedActivity | undefined {
  const id = text(value.id);
  if (!id) return undefined;
  const content = record(value.content);
  return {
    id,
    ...(text(value.createdAt) ? { createdAt: text(value.createdAt)! } : {}),
    ...(text(value.signal) ? { signal: text(value.signal)! } : {}),
    ...(text(content?.__typename) ? { type: text(content!.__typename)! } : {}),
    ...(typeof content?.body === 'string' ? { body: content.body } : {}),
  };
}

/** Parses a `LINEAR_GET_AGENT_SESSION_QUERY` response. `session: null` means Linear has no such session. */
export function parseLinearAgentSessionRead(response: unknown): LinearAgentSessionRead {
  const body = record(response);
  const data = record(body?.data);
  const viewerId = text(record(data?.viewer)?.id);
  if (!data || !viewerId) return failure(body);
  if (data.agentSession === null) return { ok: true, viewerId, session: null };
  const session = record(data.agentSession);
  const id = text(session?.id);
  const status = text(session?.status);
  if (!session || !id || !status) return failure(body);
  const comment = record(session.comment);
  const issue = parseIssue(session.issue);
  const root = parseComment(comment);
  const createdAt = text(session.createdAt);
  const updatedAt = text(session.updatedAt);
  const appUserId = text(record(session.appUser)?.id);
  return {
    ok: true,
    viewerId,
    session: {
      id,
      status,
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      ...(appUserId ? { appUserId } : {}),
      ...(issue ? { issue } : {}),
      ...(root ? { comment: root } : {}),
      replies: nodes(comment?.children).map(parseComment).filter((reply): reply is LinearConfirmedComment => reply !== undefined),
      activities: nodes(session.activities).map(parseActivity).filter((activity): activity is LinearConfirmedActivity => activity !== undefined),
    },
  };
}

/** Parses a `LINEAR_GET_ISSUE_DELEGATION_QUERY` response. `issue: null` means Linear has no such issue. */
export function parseLinearIssueDelegationRead(response: unknown): LinearIssueDelegationRead {
  const body = record(response);
  const data = record(body?.data);
  const viewerId = text(record(data?.viewer)?.id);
  if (!data || !viewerId) return failure(body);
  if (data.issue === null) return { ok: true, viewerId, issue: null };
  const issue = parseIssue(data.issue);
  return issue ? { ok: true, viewerId, issue } : failure(body);
}
