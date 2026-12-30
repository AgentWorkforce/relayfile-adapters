/**
 * Reads of an agent session and of an issue's delegate, each with the
 * authenticated app user (`viewer`) in the same request.
 *
 * Each query has a pure parser that turns Linear's GraphQL response into a
 * small typed result. A parser never throws, and it reports a definite answer
 * only from a complete response: any GraphQL error (a rate limit, a missing
 * entity, a field that failed), and any field or list the query asked for that
 * is missing, is `{ ok: false }`, never "absent" or "empty". `agentSession` and
 * `issue` are non-null in Linear's schema, so Linear reports a missing one as
 * an error, and the parsers report that as `{ ok: false }` with its error codes.
 *
 * The parsers do not check ids or statuses against what the caller expects: a
 * caller compares the returned ids with the ones it asked for and with
 * `viewerId`, and accepts only the statuses it knows.
 */
import { LINEAR_ISSUE_FIELDS } from './queries.js';

/** How many of the session's most recent activities the session read returns (newest first). */
export const LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT = 20;
/** How many of the most recent replies to the session's root comment the session read returns (newest first). */
export const LINEAR_AGENT_SESSION_READ_REPLY_COUNT = 50;
/** `labels(first: 20)` in `LINEAR_ISSUE_FIELDS`: a full page may be truncated. */
const ISSUE_LABEL_PAGE_SIZE = 20;

const DELEGATE_ISSUE_FIELDS = `
${LINEAR_ISSUE_FIELDS}
        delegate {
          id
        }
`;

const COMMENT_FIELDS = `
          id
          body
          createdAt
          user {
            id
            name
          }
`;

const ACTIVITY_FIELDS = `
          id
          createdAt
          signal
          content {
            __typename
            ... on AgentActivityPromptContent {
              body
            }
          }
`;

// Linear returns a connection newest first with `first` and oldest first with `last`.
function agentSessionQuery(withActivity: boolean): string {
  return `
  query GetAgentSession($id: String!${withActivity ? ', $activityId: ID!' : ''}) {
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
${DELEGATE_ISSUE_FIELDS}
      }
      comment {
${COMMENT_FIELDS}
        children(first: ${LINEAR_AGENT_SESSION_READ_REPLY_COUNT}, orderBy: createdAt) {
          nodes {
${COMMENT_FIELDS}
          }
        }
      }
      activities(first: ${LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT}, orderBy: createdAt) {
        nodes {
${ACTIVITY_FIELDS}
        }
      }${withActivity ? `
      requestedActivity: activities(first: 1, filter: { id: { eq: $activityId } }) {
        nodes {
${ACTIVITY_FIELDS}
        }
      }` : ''}
    }
  }
`;
}

/** An agent session (`$id`) with its issue and delegate, its comment thread and its most recent activities, with the viewer. */
export const LINEAR_GET_AGENT_SESSION_QUERY = agentSessionQuery(false);

/**
 * `LINEAR_GET_AGENT_SESSION_QUERY`, plus one activity of that session by id
 * (`$activityId`) as `requestedActivity`, wherever it falls in the session.
 */
export const LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY = agentSessionQuery(true);

/** An issue (`$id`) with its assignee and agent delegate, with the viewer. */
export const LINEAR_GET_ISSUE_DELEGATE_QUERY = `
  query GetIssueDelegate($id: String!) {
    viewer {
      id
    }
    issue(id: $id) {
${DELEGATE_ISSUE_FIELDS}
    }
  }
`;

export interface LinearReadIssue {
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
  /** Absent when Linear says the issue has no assignee. */
  assigneeId?: string;
  /** Absent when Linear says the issue has no agent delegate. */
  delegateId?: string;
}

export interface LinearReadComment {
  id: string;
  body: string;
  createdAt?: string;
  userId?: string;
  userName?: string;
}

export interface LinearReadActivity {
  id: string;
  createdAt: string;
  /** For example `stop`, on a user prompt that asks the agent to stop. */
  signal?: string;
  /** The content's GraphQL type, for example `AgentActivityPromptContent`. */
  type: string;
  /** The prompt's Markdown, for a prompt activity. */
  body?: string;
}

export interface LinearReadAgentSession {
  id: string;
  /** As Linear returned it, for example `pending`, `active`, `awaitingInput`, `stopping`, `complete`, `error` or `stale`. */
  status: string;
  createdAt: string;
  updatedAt: string;
  appUserId: string;
  /** Absent when Linear says the session has no issue. */
  issue?: LinearReadIssue;
  /** Absent when Linear says the session has no root comment. */
  comment?: LinearReadComment;
  /** Newest first, at most LINEAR_AGENT_SESSION_READ_REPLY_COUNT. Empty without a root comment. */
  replies: LinearReadComment[];
  /** Newest first, at most LINEAR_AGENT_SESSION_READ_ACTIVITY_COUNT. */
  activities: LinearReadActivity[];
  /**
   * Only for `LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY`: the activity asked
   * for, or `null` when Linear answered that the session has no activity with
   * that id. Not present for `LINEAR_GET_AGENT_SESSION_QUERY`.
   */
  requestedActivity?: LinearReadActivity | null;
}

export type LinearReadFailure = {
  ok: false;
  /** Linear's GraphQL error codes (`extensions.code`), when it gave any. */
  errorCodes: string[];
  /** `graphql_errors`: Linear reported errors, so the data is partial or missing. `malformed`: no errors, but not a complete answer. */
  reason: 'graphql_errors' | 'malformed';
};

export type LinearAgentSessionRead =
  | { ok: true; viewerId: string; session: LinearReadAgentSession }
  | LinearReadFailure;

export type LinearIssueDelegateRead =
  | { ok: true; viewerId: string; issue: LinearReadIssue }
  | LinearReadFailure;

/** Thrown inside a parser when the response is not a complete answer; a parser catches it (and anything else) as `malformed`. */
class Incomplete extends Error {}

type Fields = Record<string, unknown>;

function record(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** A field the query asked for and Linear declares non-null. */
function required(parent: Fields, key: string): unknown {
  const value = parent[key];
  if (value === undefined || value === null) throw new Incomplete();
  return value;
}

function requiredText(parent: Fields, key: string): string {
  const value = text(required(parent, key));
  if (value === undefined) throw new Incomplete();
  return value;
}

function requiredRecord(parent: Fields, key: string): Fields {
  const value = record(required(parent, key));
  if (!value) throw new Incomplete();
  return value;
}

/** A nullable object field the query asked for: `null` is Linear's answer, a missing key is not. */
function nullableRecord(parent: Fields, key: string): Fields | null {
  const value = parent[key];
  if (value === null) return null;
  const fields = record(value);
  if (!fields) throw new Incomplete();
  return fields;
}

/** Every node of a connection the query asked for. */
function connectionNodes(parent: Fields, key: string): Fields[] {
  const list = requiredRecord(parent, key).nodes;
  if (!Array.isArray(list)) throw new Incomplete();
  return list.map((node) => {
    const fields = record(node);
    if (!fields) throw new Incomplete();
    return fields;
  });
}

function errorCodes(errors: unknown[]): string[] {
  return errors
    .map((error) => text(record(record(error)?.extensions)?.code))
    .filter((code): code is string => code !== undefined);
}

function parseIssue(issue: Fields): LinearReadIssue {
  const id = requiredText(issue, 'id');
  const title = requiredText(issue, 'title');
  const team = record(issue.team);
  const project = record(issue.project);
  const labelNodes = connectionNodes(issue, 'labels');
  const assignee = nullableRecord(issue, 'assignee');
  const delegate = nullableRecord(issue, 'delegate');
  return {
    id,
    ...(text(issue.identifier) ? { identifier: text(issue.identifier)! } : {}),
    title,
    description: typeof issue.description === 'string' ? issue.description : '',
    ...(text(issue.url) ? { url: text(issue.url)! } : {}),
    ...(team ? { team: { ...(text(team.id) ? { id: text(team.id)! } : {}), ...(text(team.key) ? { key: text(team.key)! } : {}),
      ...(text(team.name) ? { name: text(team.name)! } : {}) } } : {}),
    ...(project ? { project: { ...(text(project.id) ? { id: text(project.id)! } : {}), ...(text(project.name) ? { name: text(project.name)! } : {}) } } : {}),
    labels: labelNodes.map((label) => requiredText(label, 'name')),
    ...(labelNodes.length >= ISSUE_LABEL_PAGE_SIZE ? { labelsTruncated: true as const } : {}),
    ...(assignee ? { assigneeId: requiredText(assignee, 'id') } : {}),
    ...(delegate ? { delegateId: requiredText(delegate, 'id') } : {}),
  };
}

function parseComment(comment: Fields): LinearReadComment {
  const id = requiredText(comment, 'id');
  if (typeof comment.body !== 'string') throw new Incomplete();
  const user = record(comment.user);
  return {
    id,
    body: comment.body,
    ...(text(comment.createdAt) ? { createdAt: text(comment.createdAt)! } : {}),
    ...(text(user?.id) ? { userId: text(user!.id)! } : {}),
    ...(text(user?.name) ? { userName: text(user!.name)! } : {}),
  };
}

function parseActivity(activity: Fields): LinearReadActivity {
  const id = requiredText(activity, 'id');
  const createdAt = requiredText(activity, 'createdAt');
  // `null` is Linear's "no signal"; a missing field is not an answer.
  const signal = activity.signal === null ? undefined : text(activity.signal);
  if (activity.signal !== null && signal === undefined) throw new Incomplete();
  const content = requiredRecord(activity, 'content');
  const type = requiredText(content, '__typename');
  if (type === 'AgentActivityPromptContent' && typeof content.body !== 'string') throw new Incomplete();
  return {
    id,
    createdAt,
    ...(signal ? { signal } : {}),
    type,
    ...(typeof content.body === 'string' ? { body: content.body } : {}),
  };
}

function malformed(): LinearReadFailure {
  return { ok: false, errorCodes: [], reason: 'malformed' };
}

/** The response's data, or a failure: any GraphQL error, or no data, is not an answer. */
function answerData(response: unknown): { data: Fields } | { failure: LinearReadFailure } {
  const body = record(response);
  if (!body) return { failure: malformed() };
  if (body.errors !== undefined && body.errors !== null) {
    if (!Array.isArray(body.errors)) return { failure: malformed() };
    if (body.errors.length > 0) return { failure: { ok: false, errorCodes: errorCodes(body.errors), reason: 'graphql_errors' } };
  }
  const data = record(body.data);
  return data ? { data } : { failure: malformed() };
}

/** Parses a `LINEAR_GET_AGENT_SESSION_QUERY` or `LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY` response. */
export function parseLinearAgentSessionRead(response: unknown): LinearAgentSessionRead {
  try {
    const answer = answerData(response);
    if ('failure' in answer) return answer.failure;
    const { data } = answer;
    const viewerId = requiredText(requiredRecord(data, 'viewer'), 'id');
    const session = requiredRecord(data, 'agentSession');
    const issue = nullableRecord(session, 'issue');
    const comment = nullableRecord(session, 'comment');
    const requested = 'requestedActivity' in session ? connectionNodes(session, 'requestedActivity') : undefined;
    if (requested && requested.length > 1) throw new Incomplete();
    return {
      ok: true,
      viewerId,
      session: {
        id: requiredText(session, 'id'),
        status: requiredText(session, 'status'),
        createdAt: requiredText(session, 'createdAt'),
        updatedAt: requiredText(session, 'updatedAt'),
        appUserId: requiredText(requiredRecord(session, 'appUser'), 'id'),
        ...(issue ? { issue: parseIssue(issue) } : {}),
        ...(comment ? { comment: parseComment(comment) } : {}),
        replies: comment ? connectionNodes(comment, 'children').map(parseComment) : [],
        activities: connectionNodes(session, 'activities').map(parseActivity),
        ...(requested ? { requestedActivity: requested[0] ? parseActivity(requested[0]) : null } : {}),
      },
    };
  } catch {
    return malformed();
  }
}

/** Parses a `LINEAR_GET_ISSUE_DELEGATE_QUERY` response. */
export function parseLinearIssueDelegateRead(response: unknown): LinearIssueDelegateRead {
  try {
    const answer = answerData(response);
    if ('failure' in answer) return answer.failure;
    const { data } = answer;
    const viewerId = requiredText(requiredRecord(data, 'viewer'), 'id');
    return { ok: true, viewerId, issue: parseIssue(requiredRecord(data, 'issue')) };
  } catch {
    return malformed();
  }
}
