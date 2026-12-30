/**
 * Reads of an agent session and of an issue's delegate, each with the
 * authenticated app user (`viewer`) in the same request.
 *
 * Each query has a pure parser that turns Linear's GraphQL response into a
 * small typed result. A parser never throws, and it reports a definite answer
 * only from a complete response:
 *
 * - Any non-empty `errors` is `{ ok: false, reason: 'graphql_errors' }` with
 *   Linear's error codes, even when data came back with it: Linear can answer
 *   a query in part. A rate limit and a missing entity are both errors.
 * - `agentSession` and `issue` are non-null in Linear's schema, so a missing
 *   one comes back as an error; a bare `null` or a missing one is
 *   `{ ok: false, reason: 'malformed' }`, never "absent".
 * - Any field the query asked for that is missing or has the wrong type is
 *   `malformed`. Only an explicit `null` on a field Linear declares nullable
 *   means "none" (no issue, no comment, no delegate, no signal).
 *
 * The parsers do not check ids or statuses against what the caller expects.
 * A caller must compare the returned session, activity and issue ids with the
 * ones it asked for, compare the app user and delegate with `viewerId`, and
 * accept only the statuses it knows.
 */
import { LINEAR_ISSUE_FIELDS } from './queries.js';

/** How many of the session's most recent prompts the session read returns (newest first). */
export const LINEAR_AGENT_SESSION_READ_PROMPT_COUNT = 20;
/** How many of the most recent replies to the session's root comment the session read returns (newest first). */
export const LINEAR_AGENT_SESSION_READ_REPLY_COUNT = 50;
/** `labels(first: 20)` in `LINEAR_ISSUE_FIELDS`, which asks for no page info: a full page may be truncated. */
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

// Linear returns a connection newest first with `first` and oldest first with `last`. The prompt
// list is filtered to prompts, so the agent's own progress activities cannot push a prompt off it.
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
          pageInfo {
            hasNextPage
          }
          nodes {
${COMMENT_FIELDS}
          }
        }
      }
      prompts: activities(first: ${LINEAR_AGENT_SESSION_READ_PROMPT_COUNT}, orderBy: createdAt, filter: { type: { eq: "prompt" } }) {
        pageInfo {
          hasNextPage
        }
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

/** An agent session (`$id`) with its issue and delegate, its comment thread and its most recent prompts, with the viewer. */
export const LINEAR_GET_AGENT_SESSION_QUERY = agentSessionQuery(false);

/**
 * `LINEAR_GET_AGENT_SESSION_QUERY`, plus one activity of that session by id
 * (`$activityId`) as `requestedActivity`, of any type and wherever it falls
 * in the session.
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
  identifier: string;
  title: string;
  /** Empty when Linear says the issue has no description. */
  description: string;
  url: string;
  team: { id: string; key: string; name: string };
  /** Absent when Linear says the issue is in no project. */
  project?: { id: string; name: string };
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
  createdAt: string;
  /** Absent when Linear says the comment has no user (for example, an integration's comment). */
  userId?: string;
  userName?: string;
}

export interface LinearReadActivity {
  id: string;
  createdAt: string;
  /** For example `stop`, on a user prompt that asks the agent to stop. Absent when Linear says there is none. */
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
  /** Linear has more replies than listed. */
  repliesTruncated?: true;
  /** The session's prompt activities, newest first, at most LINEAR_AGENT_SESSION_READ_PROMPT_COUNT. */
  prompts: LinearReadActivity[];
  /** Linear has more prompts than listed. */
  promptsTruncated?: true;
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

/** A non-empty string field Linear declares non-null. */
function requiredText(parent: Fields, key: string): string {
  const value = text(parent[key]);
  if (value === undefined) throw new Incomplete();
  return value;
}

/** A string field Linear declares non-null that may be empty (a body). */
function requiredString(parent: Fields, key: string): string {
  const value = parent[key];
  if (typeof value !== 'string') throw new Incomplete();
  return value;
}

/** A nullable string field: `null` is Linear's "none"; a missing key or another type is not an answer. */
function nullableString(parent: Fields, key: string): string | null {
  const value = parent[key];
  if (value === null) return null;
  if (typeof value !== 'string') throw new Incomplete();
  return value;
}

/** An object field Linear declares non-null. */
function requiredRecord(parent: Fields, key: string): Fields {
  const value = record(parent[key]);
  if (!value) throw new Incomplete();
  return value;
}

/** A nullable object field: `null` is Linear's "none"; a missing key or another type is not an answer. */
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

/** A connection's `pageInfo.hasNextPage`, which the query asked for. */
function hasNextPage(parent: Fields, key: string): boolean {
  const value = requiredRecord(requiredRecord(parent, key), 'pageInfo').hasNextPage;
  if (typeof value !== 'boolean') throw new Incomplete();
  return value;
}

function errorCodes(errors: unknown[]): string[] {
  return errors
    .map((error) => text(record(record(error)?.extensions)?.code))
    .filter((code): code is string => code !== undefined);
}

function parseIssue(issue: Fields): LinearReadIssue {
  const team = requiredRecord(issue, 'team');
  const project = nullableRecord(issue, 'project');
  const labelNodes = connectionNodes(issue, 'labels');
  const assignee = nullableRecord(issue, 'assignee');
  const delegate = nullableRecord(issue, 'delegate');
  return {
    id: requiredText(issue, 'id'),
    identifier: requiredText(issue, 'identifier'),
    title: requiredText(issue, 'title'),
    description: nullableString(issue, 'description') ?? '',
    url: requiredText(issue, 'url'),
    team: { id: requiredText(team, 'id'), key: requiredText(team, 'key'), name: requiredText(team, 'name') },
    ...(project ? { project: { id: requiredText(project, 'id'), name: requiredText(project, 'name') } } : {}),
    labels: labelNodes.map((label) => requiredText(label, 'name')),
    ...(labelNodes.length >= ISSUE_LABEL_PAGE_SIZE ? { labelsTruncated: true as const } : {}),
    ...(assignee ? { assigneeId: requiredText(assignee, 'id') } : {}),
    ...(delegate ? { delegateId: requiredText(delegate, 'id') } : {}),
  };
}

function parseComment(comment: Fields): LinearReadComment {
  const user = nullableRecord(comment, 'user');
  return {
    id: requiredText(comment, 'id'),
    body: requiredString(comment, 'body'),
    createdAt: requiredText(comment, 'createdAt'),
    ...(user ? { userId: requiredText(user, 'id'), userName: requiredString(user, 'name') } : {}),
  };
}

function parseActivity(activity: Fields): LinearReadActivity {
  // `null` is Linear's "no signal"; a missing field or another type is not an answer.
  const signal = nullableString(activity, 'signal');
  const content = requiredRecord(activity, 'content');
  const type = requiredText(content, '__typename');
  const body = type === 'AgentActivityPromptContent' ? requiredString(content, 'body') : undefined;
  return {
    id: requiredText(activity, 'id'),
    createdAt: requiredText(activity, 'createdAt'),
    ...(signal ? { signal } : {}),
    type,
    ...(body !== undefined ? { body } : {}),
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
    const repliesTruncated = comment ? hasNextPage(comment, 'children') : false;
    const promptsTruncated = hasNextPage(session, 'prompts');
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
        ...(repliesTruncated ? { repliesTruncated: true as const } : {}),
        prompts: connectionNodes(session, 'prompts').map(parseActivity),
        ...(promptsTruncated ? { promptsTruncated: true as const } : {}),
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
