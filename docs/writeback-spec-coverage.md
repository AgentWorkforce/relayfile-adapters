# Writeback Spec Coverage

This file tracks which file-native writeback discovery schemas are backed by provider contracts rather than hand-authored inline schema objects in `scripts/writeback-discovery-data.mjs`.

Contract-backed means the endpoint uses `contractEndpoint(...)`, loads its request schema through `scripts/writeback-contracts.mjs`, and emits `x-relayfile-source` provenance into the generated `.schema.json`.

## Current Coverage

| Adapter | Contract source | Contract-backed endpoints | Inline endpoints | Notes |
|---|---|---:|---:|---|
| github | OpenAPI extract in `scripts/integration-contracts/github/source/openapi.yaml`, generated from the pinned upstream description and operation list in `scripts/integration-contracts/github/writeback.openapi.json` | 5 | 3 | `issues/create`, `issues/create-comment`, `pulls/create-review`, `pulls/merge`, and `pulls/create-reply-for-review-comment` are spec-backed with small relayfile overlays. Pull request create, ref push, and pull request close (`close.json`) use inline JS schemas. |
| asana | None | 0 | 4 | Inline JS schemas. |
| azure-blob | None | 0 | 2 | Inline JS schemas. |
| bitbucket | None | 0 | 0 | Sync and webhook records are readable; retired native Issues have no writable contract. Pull-request discovery is sampled from synced records, but no file-native writeback executor is shipped. |
| box | None | 0 | 2 | Inline JS schemas. |
| clickup | None | 0 | 5 | Inline JS schemas. |
| confluence | None | 0 | 2 | Inline JS schemas. |
| docker-hub | None | 0 | 0 | Read-only Composio bridge adapter for repositories, tags, and webhooks; writeback actions are tracked for a later cloud-side integration. |
| dropbox | None | 0 | 2 | Inline JS schemas. |
| fathom | None | 0 | 0 | Read-only adapter for meetings, recording summaries/transcripts, teams, and team members; no writeback endpoints. |
| gcp | None | 0 | 0 | Read-only observer adapter for Cloud Run services, Cloud Monitoring alert policies, and Cloud Billing current state; no writeback endpoints. |
| gcs | None | 0 | 2 | Inline JS schemas. |
| gitlab | None | 0 | 9 | Inline JS schemas for issue and merge-request create/update, branch creation, merge-request accept/close/reopen, discussions, and issue notes. |
| gmail | None | 0 | 3 | Three legacy discovery schemas remain inline. The additive `/gmail` control contract owns Cloud's separate bounded 13-action Gmail surface; it is not a discovery schema or a provider executor. |
| google-calendar | None | 0 | 1 | Inline JS schemas. |
| google-drive | None | 0 | 2 | Inline JS schemas. |
| granola | None | 0 | 2 | Inline JS schemas. |
| hubspot | None | 0 | 4 | Inline JS schemas. |
| intercom | None | 0 | 3 | Inline JS schemas. |
| jira | None | 0 | 4 | Inline JS schemas. |
| linear | None | 0 | 7 | Inline JS schemas; issue/comment/label writes proxy Linear GraphQL, issue create exposes mounted team/label reference preflight, and project writes target companion `linear-relay` Nango actions. |
| notion | None | 0 | 9 | Inline JS schemas cover database page creates, page `meta.json` property updates, content replacement, and comments. |
| onedrive | None | 0 | 2 | Inline JS schemas. |
| pipedrive | None | 0 | 4 | Inline JS schemas. |
| postgres | None | 0 | 2 | Inline JS schemas; database/table shape is runtime-native rather than provider OpenAPI. |
| redis | None | 0 | 2 | Inline JS schemas; key/value shape is runtime-native rather than provider OpenAPI. |
| reddit | None | 0 | 2 | Inline JS schemas. |
| s3 | None | 0 | 2 | Inline JS schemas. |
| salesforce | None | 0 | 5 | Inline JS schemas. |
| shortcut | None | 0 | 9 | Inline JS schemas for Shortcut categories, custom fields, epics, groups, iterations, labels, milestones, projects, and stories; members and workflows are read-only and excluded from writeback. |
| sharepoint | None | 0 | 2 | Inline JS schemas. |
| slack | None | 0 | 4 | Inline JS schemas. |
| teams | None | 0 | 3 | Inline JS schemas. |
| telegram | None | 0 | 7 | Inline JS schemas for Telegram Bot API messaging (send and edit; edit shares the send schema), reactions, callbacks, inline query answers, commands, and menu buttons. |
| x | None | 0 | 0 | Read-only social search adapter; no writeback endpoints. |
| zendesk | None | 0 | 3 | Inline JS schemas. |

## Updating This File

When an adapter moves an endpoint from `endpoint(...)` to `contractEndpoint(...)`:

1. Add or update a contract manifest under `scripts/integration-contracts/<adapter>/`.
2. Pin the upstream OpenAPI description in the manifest's `upstream` block (immutable URL and SHA-256) and list the operations, then run `node scripts/extract-openapi-contract.mjs <adapter>`. It writes the request contracts of those operations under `source/`, where only the manifest loads them. Do not commit the full description. Run the script again after changing the operation list or the pin; `--check` compares the committed extract with upstream.
3. Regenerate discovery with `node scripts/generate-writeback-discovery.mjs`.
4. Run `npm run test:writeback-discovery`.
5. Update this table with the new contract-backed and inline endpoint counts.

Use overlays only for relayfile-specific behavior or provider spec gaps. If most of a schema is still described in an overlay, leave it marked inline until the contract carries the bulk of the shape.
