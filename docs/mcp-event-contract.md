# MCP event declarations

Adapters own MCP event knowledge alongside `src/inbound.ts`, in `src/mcp-events.ts`.
Export a non-empty `mcpEvents` array of `McpEventDeclaration` values. Import the
runtime contract from `@relayfile/adapter-core/mcp-events`. The contract has no
Node imports, transport/database dependencies or Relayfile mount requirement.

Each declaration owns a short discovery definition (description at most 400 characters) (`name`, `description`,
`delivery`, subscription `inputSchema`, thin wake `payloadSchema`), a semantic
`revision`, an argument parser, a filter matcher, webhook/record normalization,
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
The version includes the explicit list of adapters without declarations. It is
not a runtime registry: consumers import executable declarations from adapters.
Increment a declaration revision when its behavior changes without a schema
change. Missing builds, malformed declarations and duplicate names fail generation. Discovery schemas are validated as JSON Schema 2020-12 in the Node generator. Payload schemas must require string `agent` and `summary`, with a summary limit of at most 200 characters. Shared truncation preserves surrogate pairs so event inserts remain valid JSON text.
The existing core `catalog:check` task runs after all workspace builds and checks
MCP event drift in the root gate. Feature PRs leave versions to the publish workflow.

The wire contract follows [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and the [MCP Events draft](https://github.com/modelcontextprotocol/ext-events/blob/main/docs/design-sketch-proposal.md).

## Provider exports and filters

Import declarations from `@relayfile/adapter-<provider>/mcp-events`. Each package
also re-exports its declarations from its root. A declaration's parser
canonicalizes subscription arguments; store those parsed arguments and reuse
its matcher for both live delivery and replay.

| Event | Subscription filters | Input payload |
| --- | --- | --- |
| `github.pull_request` | required `repo`; optional `pullNumber`, `events`, `actions` | Raw normalized GitHub webhook, including repository and PR/review/comment. `closed` matches merged PRs. |
| `github.issue` | required `repo`; optional `issueNumber`, `actions`, `labels` (any label) | Plain issue or issue-comment webhook. PR comments belong only to `github.pull_request`; a removed label still matches. |
| `github.branch` | required `repo`; optional exact `branch` or `branchPrefix`, `actions` | Branch `push` events with `created`/`updated`/`deleted`; tags are ignored. Default is created only; `updated` opts into pushes to existing branches. Wake data includes `previousSha`. |
| `slack.message.created` | required `channel`; optional `mention: true`, `connectionId` | Adapter-normalized message record and top-level `eventType` of `message.created`, `app.mention` or native `app_mention`. |
| `notion.page.updated` | `page` (UUID or Notion URL) or `database` (UUID) required; optional `connectionId`; page + database means AND | Fetched page record with upstream `eventType`; pass `timestamp` when edit time is absent. Created, edited, moved, restored and lock/unlock notifications are supported; deletions are ignored. |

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
