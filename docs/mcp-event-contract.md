# MCP event declarations

Adapters own MCP event knowledge alongside `src/inbound.ts`, in `src/mcp-events.ts`.
Export a non-empty `mcpEvents` array of `McpEventDeclaration` values. Import the
runtime contract from `@relayfile/adapter-core/mcp-events`. The contract has no
Node imports, transport/database dependencies or Relayfile mount requirement.

Each declaration owns a short discovery definition (description at most 400 characters) (`name`, `description`,
`delivery`, subscription `inputSchema`, thin wake `payloadSchema`), a semantic
`revision`, `nextSteps` text, `sourceWebhookTypes`, an argument parser, a filter matcher, webhook/record normalization,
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
  const detail = entry.declaration.detail(occurrence);
  const wake = entry.declaration.payload(occurrence, inboxName);
  // Persist and deliver through the host's existing event transport.
}
```

`list()` returns all executable entries in deterministic name order; `get(name)`
returns an entry or `undefined`. Each exposes `name`, short `description`, schemas,
`delivery`, provider/package ownership, revision, `nextSteps`, `sourceWebhookTypes`,
`parseFilters`, `matches`, and the complete executable `declaration`. The parser
and matcher are the original provider functions, preserving existing canonical
filters and subscription IDs. `catalogVersion` and the exported
`MCP_EVENT_CATALOG_VERSION` identify the aggregate's own generated snapshot. The snapshot is generated alongside core metadata; a later core metadata update cannot silently relabel or invalidate an older registry.
`envelope()` returns JSON-compatible flattened discovery entries with that version.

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

The new aggregate is temporarily held from release in
`scripts/resolve-publish-targets.mjs`. `all`, `missing` and group aliases skip it;
naming `mcp-events` explicitly is refused. Remove that hold only in the PR carrying
owner publish approval after npm first-release/trusted-publisher setup is ready.
Unrelated releases continue normally; a `missing` run with nothing else new exits
successfully without publishing.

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
| `slack.message.created` | required `channel`; optional `mention: true`, `connectionId` | Adapter-normalized message record and top-level `eventType` of `message.created`, `app.mention` or native `app_mention`. |
| `notion.page.updated` | `page` (UUID or Notion URL) or `database` (UUID) required; optional `connectionId`; page + database means AND | Fetched page record with upstream `eventType`; pass `timestamp` when edit time is absent. Created, edited, moved and restored notifications are supported; deletions and lock/unlock notices are ignored. |

GitHub repo matching is case-insensitive; branch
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
