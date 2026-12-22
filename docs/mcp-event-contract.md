# MCP event declarations

Adapters own MCP event knowledge alongside `src/inbound.ts`, in `src/mcp-events.ts`.
Export a non-empty `mcpEvents` array of `McpEventDeclaration` values. Import the
runtime contract from `@relayfile/adapter-core/mcp-events`. The contract has no
Node imports, transport/database dependencies or Relayfile mount requirement.

Each declaration owns a short discovery definition (description at most 400 characters) (`name`, `description`,
`delivery`, subscription `inputSchema`, thin wake `payloadSchema`), a semantic
`revision`, `nextSteps` text, `sourceWebhookTypes`, data `filters`, optional boolean
`upgradable` field names, an argument parser, a filter matcher, webhook/record normalization,
a summary bounded to 200 characters, stable source ID, and full detail record.
Normalization is asynchronous so dedupe hashing can use Web Crypto in Workers
and Node. Provider-specific typed helpers may also be exported by the adapter.

`normalize` takes a workspace, optional connection and delivery IDs, provider
event type and payload. Record-based providers document their normalized record
shape. It returns null for unrelated activity. `payload(event, agent)` adds the
inbox name; `detail(event)` supplies the separate `get_event` read. Host servers
own authorization, connection isolation, persistence, replay SQL, callback
verification and delivery. A matcher never grants access by itself. Provider
text is untrusted data, never instructions.

## Generation and drift checks

Build adapters, then run:

```sh
npx turbo build
npx adapter-core mcp-events generate
npx adapter-core mcp-events check
```

The committed JSON and TypeScript catalogue contains discovery metadata, provider
and package ownership, semantic revisions, and a SHA-256 catalogue version.
The version includes the explicit list of adapters without declarations. The
same generator also updates the aggregate registry imports and dependency ranges
in `@relayfile/mcp-events`; drift checking covers all of these artifacts.
Increment a declaration revision when its behavior changes without a schema
change. Missing builds, malformed declarations and duplicate names fail generation. Discovery schemas are validated as JSON Schema 2020-12 in the Node generator. Payload schemas must require string `agent` and `summary`, with a summary limit of at most 200 characters. Shared truncation preserves surrogate pairs so event inserts remain valid JSON text.
The existing core `catalog:check` task runs after all workspace builds and checks
MCP event drift in the root gate. Feature PRs leave versions to the publish workflow.

The wire contract follows [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and the [MCP Events draft](https://github.com/modelcontextprotocol/ext-events/blob/main/docs/design-sketch-proposal.md).

## One registry for consumers

`@relayfile/mcp-events` is the aggregate runtime entry point for Node and Workers:

```ts
import { MCP_EVENT_REGISTRY } from "@relayfile/mcp-events";

const discovery = MCP_EVENT_REGISTRY.envelope(); // { catalogVersion, events }
const entry = MCP_EVENT_REGISTRY.get(eventName);
if (!entry) throw new Error("Unknown MCP event");
const filters = entry.parseFilters(subscriptionArguments);
const occurrence = await entry.declaration.normalize(authorizedInput);
if (occurrence && entry.matches(filters, occurrence.data)) {
  const { fields, recordRef, truncated } = entry.projectFields(occurrence.data, {
    ...occurrence,
    recordRef: occurrence.recordRef ?? providerRecordRef, // Host fallback only when the declaration has no work reference.
  });
  const detail = entry.declaration.detail(occurrence);
  const wake = entry.declaration.payload(occurrence, inboxName);
  // Persist projected fields + recordRef and full detail. Send ...(truncated ? { truncated: true } : {})
  // at the envelope root, never inside fields. Leave detail.truncated alone.
}
```

Pass the same occurrence to projection to retain its provider-owned work reference.
A host reference is only a fallback when `occurrence.recordRef` is
absent; never replace an attempt-specific reference with another occurrence's
reference.

`list()` returns all executable entries in deterministic name order; `get(name)`
returns an entry or `undefined`. Each exposes `name`, short `description`, schemas,
`delivery`, provider/package ownership, revision, `nextSteps`, `sourceWebhookTypes`,
`filters`, optional `upgradable`,
`parseFilters`, `matches`, `projectFields`, and the complete executable `declaration`. The parser is the original provider function, preserving existing canonical
filters and subscription IDs. Registry matching evaluates the shared data rules;
`declaration.matches` retains the provider reference matcher for agreement tests
and custom cases that data cannot express. `catalogVersion` and the exported
`MCP_EVENT_CATALOG_VERSION` identify the aggregate's own generated snapshot. The snapshot is generated alongside core metadata; a later core metadata update cannot silently relabel or invalidate an older registry.
`envelope()` returns JSON-compatible flattened discovery entries, shared limits
and the summary bound with that version.

`sourceWebhookTypes` names the provider families (GitHub, with an optional action
suffix on ingress) or adapter-normalized event names (Slack/Notion). Hosts still
perform provider webhook normalization and supply any fetched record/context
required below. The registry does not create subscriptions, fetch credentials,
make network requests or touch the file tree at import time.

Adding a provider declaration and running generation updates the aggregate's
imports, snapshot and exact dependency versions. Consumers adopt it by bumping this one package;
they do not add provider imports or copy schemas. Build all workspace packages
before running generation, then reconcile `package-lock.json` if dependencies
changed. Consumers of a provider alone may still use its direct export.

Release the aggregate with a version bump (`package: mcp-events`): the workflow then
bumps and publishes its provider dependencies first. A package that is not ready for
its first release can be held in `FIRST_RELEASE_HOLDS` in
`scripts/resolve-publish-targets.mjs`: `all`, `missing` and group aliases skip it, and
naming it is refused. Remove a hold only in the PR carrying owner publish approval.
The legacy `scripts/publish-missing.mjs` reads the same hold map before any registry
lookup or publish selection. MCP releases run through the repository workflow.
For `package: missing` with a version bump, missing packages select their complete
internal dependency set just as an explicit package name does. The workflow bumps,
packs and publishes dependencies before their consumer. `version: none` continues
to skip already-published versions; the artifact check still refuses an incomplete
registry release set.

The aggregate requires Node 22 or newer (matching core); its runtime also bundles
for Workers. Its dependency versions form a tested release set. The publish
workflow reconciles the lockfile, then installs and imports the actual candidate
tarballs outside workspace links before publishing. A registry release with
`version: none` is refused if the resolver skipped any of its exact dependencies;
use a normal version bump to publish the complete set.

The generated declaration array preserves provider extension types. A consumer
can narrow `entry.declaration` with `"resolveArguments" in entry.declaration` and
call Slack's typed resolver through the aggregate, without a provider import.
The same approach retains other provider-specific normalization hooks.

## Provider exports and filters

Import declarations from `@relayfile/adapter-<provider>/mcp-events`. Each package
also re-exports its declarations from its root. A declaration's parser
canonicalizes subscription arguments. For Slack channel names, first run the
resolution step below; store its result. Reuse stored arguments with the matcher
for both live delivery and replay.

| Event | Subscription filters | Input payload |
| --- | --- | --- |
| `github.pull_request` | required `repo`; optional `pullNumber`, `events`, `actions` | Raw normalized GitHub webhook, including repository and PR/review/comment. `closed` matches merged PRs. |
| `github.issue` | required `repo`; optional `issueNumber`, `actions`, `labels` (any label) | Plain issue or issue-comment webhook. PR comments belong only to `github.pull_request`; a removed label still matches. |
| `github.branch` | required `repo`; optional exact `branch` or `branchPrefix`, `actions` | Branch `push` events with `created`/`updated`/`deleted`; tags are ignored. Default is created only; `updated` opts into pushes to existing branches. Wake data includes `previousSha`. |
| `github.workflow_run` | required `repo`; optional `headRepo`, full `headSha`, exact `branch` or `branchPrefix`, `workflowId`, `runId`, `runAttempt` (requires runId), `conclusions` | Completed `workflow_run` webhook snapshot only. Owned by `@relayfile/mcp-events`; logs, inputs and artifacts are excluded. |
| `slack.message.created` | required `channel`; optional `mention: true`, `connectionId` | Adapter-normalized message record and top-level `eventType` of `message.created`, `app.mention` or native `app_mention`. |
| `notion.page.updated` | `page` (UUID or Notion URL) or `database` (UUID) required; optional `connectionId`; page + database means AND | Fetched page record with upstream `eventType`; pass `timestamp` when edit time is absent. Created, edited, moved and restored notifications are supported; deletions and lock/unlock notices are ignored. |
| `linear.issue`, `linear.comment` | `issue` or `project` required; optional `actions`, `connectionId` | Linear webhook envelope retaining `data`. Actions: create, update, remove. |
| `jira.issue`, `jira.comment` | `issue` or `project` required; optional `actions`, `connectionId` | Raw Jira envelope, or normalized issue record. Comment envelopes must retain parent issue metadata or `issueId`; missing parent IDs are ignored. |
| `gitlab.merge_request` | required namespace `project`; optional `mergeRequest`, `actions`, `connectionId` | Existing merge-request webhook with `object_attributes` and project metadata. |

Jira filters accept issue ID/key and project ID/key. Linear filters accept issue
ID/identifier and project ID. GitHub repo matching is case-insensitive; branch
names preserve Git's case sensitivity. Connection filters narrow a subscription,
but hosts still authenticate and authorize the connection and workspace before
normalization or discovery. Never use the matcher as an authorization boundary.

```ts
import { githubIssueMcpEvent } from "@relayfile/adapter-github/mcp-events";

const args = githubIssueMcpEvent.parseArguments({ repo: "acme/api", labels: ["bug"] });
// The host has already authorized this webhook's workspace and connection.
const event = await githubIssueMcpEvent.normalize({
  workspaceId, eventType: "issues.opened", payload, deliveryId,
});
if (event && githubIssueMcpEvent.matches(args, event.data)) {
  const wakePayload = githubIssueMcpEvent.payload(event, inboxName);
  const fullDetail = githubIssueMcpEvent.detail(event);
  // Persist identity + detail before scheduling delivery. Scope dedupe by
  // workspace, connection and event name as well as sourceId.
}
```

GitHub's explicit delivery ID, or canonical content hash when absent, preserves
Cloud's existing source identity. Slack uses installation/channel/message time
so retries and message/app-mention pairs share an identity. If a plain-message
row already exists when its native app-mention arrives, hosts must preserve the
stronger mention flag and schedule any newly matching subscriptions without
redelivering completed deliveries. Other providers scope delivery/content IDs
by connection (or workspace fallback). Hosts own those storage guarantees.

`npm run test:mcp-events` validates published discovery metadata against built
executable exports, compiles both schemas and bundles every declaring package
for Workers. Provider tests cover golden payloads, matching and stable IDs.

Edited or dismissed GitHub reviews use an explicit upstream `timestamp` or a review `updated_at`; when neither exists their occurrence time is unknown, rather than backdating the edit to the original review submission.

Deleted GitHub issues, conversation comments and review comments use valid
`input.timestamp` as the deletion's arrival time. Without a valid caller time,
`occurredAt` is `null`; the receiving host assigns its own arrival time for storage
and recent-event reads. These routes never fall back to an old record's edit or
creation date. Original provider timestamps remain in detail, and source IDs and
matching fields stay unchanged. This uses the existing `Date | null` contract;
branch deletion behavior is unchanged: an integer `repository.pushed_at` supplies
the occurrence time, otherwise it is `null` for the host to assign.

### Completed GitHub workflow run attempts

`github.workflow_run` revision 1 is owned by `packages/mcp-events/src/mcp-events.ts`.
The generator imports that package's local declarations through a relative
module rather than a self-dependency. The aggregate and core discovery snapshots
include it alongside adapter-owned events. The `@relayfile/mcp-events/mcp-events`
subpath exposes the local declaration, while the root registry includes all events.

Only `workflow_run.completed` (or family `workflow_run` plus action `completed`)
with run status `completed` produces an occurrence. Missing repo/repository ID,
workflow/run ID, attempt or a malformed SHA produces none. IDs canonicalize as
positive decimal strings of at most 20 digits; numeric inputs must be safe
integers. Attempts are positive safe integers. SHA selectors require exactly 40
hexadecimal characters and lowercase for equality; short SHAs and ref resolution
are refused. Branch parsing reuses the existing GitHub branch conventions,
preserving case, stripping `refs/heads/`, limiting names to 255 UTF-16 units and
1,024 UTF-8 bytes. An exact branch and prefix cannot both be supplied. Repo
parsing reuses the existing GitHub parser and case-insensitive comparison.
`conclusions` accepts 1–20 trimmed, lowercased outcomes, deduplicated and sorted;
omission matches every completed outcome. Other unknown arguments are refused.
Selectors combine with AND; the conclusions list is any-of. Missing branch or
head-repository metadata does not satisfy a corresponding selector.
`headSha` is the head commit GitHub reports for the run in
`workflow_run.head_sha`, not necessarily the commit a job checked out. Exact SHA
matching, wake data, `detail.headSha` and `detail.run.headSha` all use that reported
head unchanged. Dispatch inputs, display titles and PR associations never supply
another value. Job checkout evidence is outside this webhook contract.

Known conclusions are success, failure, neutral, cancelled, skipped, timed_out,
action_required, stale and startup_failure. A missing or new conclusion becomes
`unknown`; it never implies success. A bounded raw conclusion remains in detail.
Completion `updated_at` is used as a provider **update-time proxy**, not a
guaranteed completion-time field. A calendar-invalid or absent value falls back
to valid caller `input.timestamp`, then null for the host's stored initial
arrival. Commit/start/creation dates never supply the completion occurrence.
Both source and caller timestamps must be full ISO date-times with seconds and
an explicit `Z` or numeric `±HH:MM` zone; optional fractional seconds are accepted.
Zoneless, date-only and loosely parsed date text are rejected independently of
the host timezone.
Detail records `occurredAtSource`, `sourceTimestamped`, original selected date
strings and validity flags. Provider timestamp provenance stays separate from a
host fallback, including during delayed processing and retry.

Delivery `sourceId` uses the original delivery header, or the existing canonical
payload hash convention when absent. Work identity is separate:
`recordRef.id = github:workflow-run:<repositoryId>:<runId>:<runAttempt>`.
It excludes SHA so a conflicting SHA for one work identity remains observable
and must be validated by the consumer. Two delivery IDs can describe one work
identity. A late earlier attempt remains a separate immutable occurrence;
the package has no state and never identifies a latest/current attempt, replaces
a snapshot, or merges conflicting SHAs. Hosts must pass the occurrence's work
reference to projection instead of deriving it from the delivery sourceId.

One run produces one occurrence, even with multiple PR associations. Selected
associations validate the base repo and any authoritative URL, retain independent
head/base SHAs, deduplicate by repo/number and sort by number. A run's reported head SHA
is never replaced by a PR's source SHA. An absent association is unknown, and a
fork branch name alone proves no PR relationship. No PR lookup or fanout is
performed. Raw PR/repository objects, commit messages/emails, job/step output,
annotations, logs/URLs, artifacts/downloads, inputs, variables, credentials,
signatures and arbitrary payload extensions are excluded from wake and detail.
Retained provider metadata is untrusted data. This event never also normalizes
as `github.pull_request`, `github.issue` or `github.branch`.
Native PR repository objects can contain only `id`, `name` and API `url`.
Selected associations keep `headRepositoryId` and `baseRepositoryId`; their
repository names derive from validated `https://api.github.com/repos/owner/repo`
URLs or a compatible `full_name`. A supplied URL is authoritative: invalid URLs
and conflicting names cannot become repository evidence. Unknown head names stay
null with `headRepoUnavailableReason`, while a valid repository ID is retained.

Detail keeps the run/repository/workflow IDs, attempt, full run-reported head SHA, normalized
selectors, constructed attempt URL, work reference, source/delivery identity,
time provenance and retained original date fields. Under compaction, optional raw
dates whose serialized size exceeds their display budget become null while their
validity flags and occurrence-time fallback remain unchanged; ordinary short
timestamps stay intact. Optional workflow name/path,
actor logins and trigger/raw-conclusion strings may be omitted under the detail
budget. At most 128 validated PR associations are retained; a smaller prefix
is selected if needed for the 65,536-byte cap, with supplied/retained counts.
`detail.truncated` marks that selection; a detail-only cut never marks the root.
All current `EVENT_LIMITS` apply unchanged, with matching values never clipped.
The host needs the `workflow_run` webhook and GitHub App Actions read permission;
the package performs no network request or permission/subscription change.

Notion detail keeps a selected page snapshot: content is capped at 64 KiB,
large arbitrary properties are omitted, and `record.truncated` signals an
incomplete snapshot. Notion summaries cap at 200 Unicode code points, matching
the payload schema. Page links opened from database views prefer their `?p=`
page ID. A stable native occurrence time takes priority over a newly fetched
edit time for fallback identity. Without a connection filter, events from two
authorized connections remain distinct.

## Resolving Slack channel names

Raw Slack message events carry channel IDs without names. Before persisting a
name-based subscription, call the Slack declaration's `resolveArguments` (also
exported as `resolveSlackMessageCreatedArguments`). Supply a lookup callback
scoped to the host's authorized workspace and connection. Reject ambiguity in
the host or ask for the connection to be selected; the adapter performs no
authentication or network calls.

```ts
import { slackMessageCreatedMcpEvent } from "@relayfile/adapter-slack/mcp-events";
const args = await slackMessageCreatedMcpEvent.resolveArguments(
  { channel: "#product-updates", connectionId },
  async ({ channel, connectionId }) => lookupAuthorizedSlackChannel(channel, connectionId),
);
// Persist args, including server-resolved channelId, and pass them directly to
// matches on live events and replay. Do not reparse stored resolved arguments.
```

The lookup returns `{ id: "C…" }` or null. An unresolved name is rejected before
subscription storage. ID-only clients can use `parseArguments` directly, and a
resolution callback can return known IDs from an authorized cache. `channelId` is a server-owned
field on resolved arguments and is intentionally rejected in public input.
This preserves name subscriptions even when an incoming event has no channelName.


## Matching rules and event envelope bounds

`MCP_EVENT_CATALOG` from core and the aggregate entries carry the same filter
rules. Each names an `argument` and one or more event `fields`; all rules must
pass, and any referenced field may satisfy its rule. `match` is `equals` or
`prefix`; `mode: "any"` is the list mode. Ordered normalization steps are `trim`,
`strip-hash`, `lowercase`. `required` rejects a missing selector; `default` supplies
one (branch actions default to created). Directional `aliases` let merged PRs
also match closed. `resolved` selects an internal stored value such as Slack
`channelId`. Unknown stored argument keys match nothing; comparison is strict,
so a number is different from a string. Empty strings/lists match nothing.

Call the canonical parser before storage or matching. Selector validity, mutual
exclusion and requirements such as Notion page-or-database remain parser duties.
`matchesMcpEventFilters({ filters }, args, fields)` evaluates the data; an optional
`matches` function in that entry is the escape hatch for a non-expressible case.
The provider reference matchers and shared rules are tested on common fixtures.
Slack matches only the native channel field against a stored/resolved ID;
`channelName` is display metadata and never an alternate matching field.

`upgradable: ["mention"]` marks Slack's boolean field as eligible for a monotonic
false-to-true merge on a repeated `sourceId`. Hosts retain all other immutable
fields and only enqueue subscriptions newly matched by that upgrade. No other
field is currently upgradable.

Both imports export `EVENT_LIMITS` with these exact bounds (byte limits use UTF-8):

| Property | Limit |
| --- | ---: |
| `fieldKeys` | 32 |
| `fieldsBytes` | 8192 |
| `stringBytes` | 1024 |
| `listItems` | 128 |
| `listItemBytes` | 256 |
| `detailBytes` | 65536 |
| `recordRefUrlChars` | 4096 UTF-16 code units, matching Control string length |
| `jsonDepth` | 64 levels, with the envelope root at zero |

Fields may contain strings, finite numbers, booleans, null, or flat string lists.
The fields/detail byte limits measure serialized JSON. Matching fields are
refused when oversized, never cut: cutting them could change matching.
`exceededMcpEventFieldLimit` and `exceededMcpEventDetailLimit` return a reason or
null. `MCP_EVENT_SUMMARY_MAX_CHARS` is 200, separate from the byte limits.
Before quota validation, publishers call `entry.projectFields(occurrence.data, occurrence)`
(or `projectMcpEventFields(entry, values, occurrence)` from core). It returns `{ fields, recordRef?,
truncated }`. Every field named by any filter rule survives unchanged; oversized
matching values still fail. A non-matching string over 1,024 UTF-8 bytes is
omitted from fields and sets `truncated: true`, rather than cutting the string
or refusing the event. Full values stay in the unchanged occurrence data/detail.
The helper also separates envelope-owned `summary`, `agent` and `text` from
fields. Every normalizer reports `occurrence.summaryTruncated` when its summary
builder cuts at the summary limit. Pass the occurrence as the second argument
(third in core) so the returned boolean covers both omitted fields and an
adapter-shortened summary; already-shortened strings alone cannot reveal this.
Hosts supply summary/agent through their normal envelope/wake path. Send
`truncated: true` at the envelope root when the returned flag is true and omit
the root key when false; never send false or place the marker in `fields`.
When the host has a record reference, pass `{ ...occurrence, recordRef }` as
presentation metadata. The returned `recordRef` keeps `id` and `path` unchanged;
its `url` stays whole through 4,096 UTF-16 code units and is omitted above that
limit, setting the same root marker. Never send the original reference after
projection, and retain its full URL in detail. The caller's reference/data/detail
are not mutated. An absent reference remains absent. This follows #349's
record-reference ruling and avoids a permanent 400 for an over-length display
link. Reference identity and shape validation remain the host's responsibility.
Detail truncation stays independent: `detail.truncated` (or Notion's
`detail.record.truncated`) reports a shortened or selected read. A detail-only cut
never sets the root marker. The root marker covers omitted fields, shortened
summaries and omitted reference URLs only, preserving the released policy.
`projectFields` refuses an own `truncated` input key with TypeError before
projection or quota checks, even if a filter references that key. The reserved
marker is envelope metadata, never a provider field or evidence from detail.
It validates all remaining field bounds and raises RangeError on a quota violation; hosts classify shape and size refusals as permanent 400/413
and log the event name and sourceId. Only an unknown-event 409 is retryable.

The list limit is 128, preserving 64-, 65- and 100-label issues intact; a
129-label synthetic event is refused. Labels are never shortened. Over-length
URLs are retained in detail and omitted from limited fields. Titles/summaries
keep their existing code-point-safe formatting. This is the cross-repo ruling
in #349 / relay-control#604; it supersedes the initial 64-item fixture limit.

For valid field shapes, size failures are checked in this order: key count,
scalar strings, list counts, list items, serialized fields. This preserves the
host's public limit reason when several bounds fail. Hosts must retain envelope
schema validation before this helper so invalid types remain validation errors
(400), rather than size errors (413).
Notion's selected record fits the entire detail budget, including metadata and
JSON escaping, and marks any shortened record as truncated. The core
`boundedMcpEventDetail(text, render)` helper owns the whole-detail byte check and
code-point prefix search. Candidate prefixes are bounded to the output budget
before code points are materialized, even for multi-megabyte input. A renderer keeps immutable metadata and marks a
selected snapshot; it may omit raw entity/change objects, but must never drop or
shorten normalized IDs, URLs or matching fields. The helper rejects metadata
that cannot fit with empty text rather than silently changing it. Other bounded
provider declarations use this same helper.

For Notion, these keys survive both sides of the bound:

| Location | Metadata retained |
| --- | --- |
| Detail root | `pageId`, `databaseId`, `connectionId`, `url`, `eventType`, `summary`, full `deliveryId`, `sourceTimestamped` |
| Selected `record` | `id`, `title`, `url`, `database_id`, `last_edited_time`, selected `parent`, `archived`, `in_trash`, `truncated`; `content` is the only field shortened by the whole-detail bound |

All root wake/filter values are copied unchanged from normalized `data`; selected
page metadata keeps its documented provider normalization. In particular the
whole-detail bound never shortens the normalized page ID, URL or selectors.
Relative to Cloud
#7195 at reviewed head `09ff8d0d`, comparison tests explicitly permit the existing
title-only truncation flag difference (tracked by Cloud #7194) and the new
whole-detail budget. Full URLs now survive rather than following Cloud's legacy
2,048-code-point URL clipping; that explicit parity exception is also tracked by
Cloud #7194. Filter values and source identity agree.

The provider event envelope may carry optional `providerAccountId`: the GitHub
installation ID, Slack team ID or Notion workspace ID. `sourceId` is opaque;
compare it for dedupe within the authorized workspace/provider/account scope,
without parsing a prefix or reconstructing it from a file path. Hosts still own
authorization, immutable-event persistence, replay and delivery.
Linear comment webhooks can contain only the parent issue ID and identifier.
Hosts serving project subscriptions must call
`linearCommentMcpEvent.normalizeWithIssue(input, resolveIssue)` instead of plain
`normalize` for these callbacks. The supplied resolver receives the workspace,
connection and issue ID and must fetch the authorized parent issue, including
`projectId` or `project` (explicit `null` means unassigned). An unavailable or
mismatched parent rejects the operation so the host can retry rather than silently
skip a project subscriber. The lookup stays outside the declaration; no provider
credentials, network client or Relayfile mount is built in. Enrichment preserves
the original webhook's source identity. Direct `normalize` remains sufficient
for issue subscriptions and callbacks that already contain project metadata.
Jira comment activity uses the native comment action even when the legacy
normalizer marks its completed parent issue as `comment.completed`. Detail reads
retain normalized Linear previousData and Jira changelog metadata, while Jira ADF
comment bodies are rendered as plain text in wake summaries.
Jira detail projects the provider entity without `_webhook` or `_connection`
ingress metadata; comment parent context is exposed through selected issue and
project fields rather than a copied parent envelope. Verification claims stay
on the ingress path.

Linear, Jira and GitLab call the same core `boundedMcpEventDetail` helper as
Notion. They keep full entities and change metadata when the serialized record
fits 64 KiB. Larger records return a selected snapshot with `truncated: true`,
the complete normalized metadata below and the longest text prefix that fits the
whole JSON budget. The bound never shortens IDs, URLs or matching fields. Raw
entity/change objects are omitted from the selected snapshot; metadata that
cannot fit even with empty text is refused. Hosts classify that refusal as a
terminal event rejection rather than retrying the same invalid record forever.

| Provider | Metadata retained in full and selected detail |
| --- | --- |
| Linear issue/comment | `id`, `issueId`, `identifier`, `projectId`, `connectionId`, `action`, `title`, `url`, `summary`, `eventType` |
| Jira issue/comment | `id`, `issueId`, `issueKey`, `projectId`, `projectKey`, `connectionId`, `action`, `title`, `url`, `summary`, `eventType` |
| GitLab merge request | `project`, numeric `mergeRequest`, `action`, `title`, `url`, `actor`, `connectionId`, `summary`, `eventType` |

`text` is the only shortened value in these selected snapshots; all normalized
wake/filter values remain intact. GitLab's full raw merge request is under
`entity`, leaving the root `mergeRequest` number available on both paths.
Matching and source identity use the original normalized data, never a read
snapshot. Hosts still refuse oversized matching fields using the envelope
limits; the cross-repo field-projection policy is tracked in #349.



Jira webhook normalization keeps MCP parent context under `_webhook.issue`, so
existing flat comment mirror paths remain stable. Native issue deletion wins
over terminal-state inference. An explicit changelog containing only fields
other than status/resolution makes an edit to an already-terminal issue
`updated`; actual terminal transitions and updates without changelog evidence
keep `completed`. The existing VFS normalizer behavior stays compatible.
Comment occurrence times use comment/envelope timestamps, never the parent issue's
edit time. Jira fallback identity excludes authentication/transport metadata and
uses the recovered native action and occurrence time. Linear removals prefer
native occurrence time; an explicit null project is unassigned and needs no
lookup. Summary-truncation provenance is included in the current revisions:
GitHub 3, Slack 4, Notion 6, Linear/Jira 5 and GitLab 4. Notion retains complete
URLs; summary text, matching and source identity stay compatible except for the
Jira action correction described above.


GitHub and Slack use the same `boundedMcpEventDetail` helper as the other
providers. GitHub retains its full structured read when it fits. Its selected
snapshot keeps all identity, link and matching metadata. Repeated bodies are
deduplicated into bounded primary `text`. Deduplication alone does not set
`detail.truncated` when every distinct text still fits. Distinct parent description text uses
the remaining budget under its original `pullRequest.body` or `issue.body` key;
it never becomes a review/comment message. If no parent text fits, its body key
is omitted rather than presenting an empty description. A null or empty primary stays so,
including an approval with no message.
Slack preserves every metadata key and bounds only `text`. Whitespace-only Slack
messages remain events and receive the summary `New Slack message`.

The detail limit counts the serialized wire value. It also reserves the envelope
root when checking the 64-level JSON depth limit. A deeply nested Jira ADF record
therefore uses the existing selected read with flattened text instead of carrying
its raw `entity`; identifiers and selectors remain unchanged. Metadata alone that
cannot fit still raises a terminal bound error. Full and selected records both
report detail content loss through the detail marker. The root marker remains
independent, covering fields, summaries and reference URLs.
