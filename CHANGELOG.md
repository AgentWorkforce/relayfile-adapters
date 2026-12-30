# Changelog

Cross-package release notes for the relayfile adapters workspace. Add package-scoped entries under `[Unreleased]` as changes land.

## [Unreleased]

### Added

- `@relayfile/docs-to-spec` is a new package holding the docs-to-spec tooling that used to ship inside `@relayfile/adapter-core`: `DocsCrawler`, `APIExtractor`, `SpecGenerator`, `MappingGenerator`, `ChangeDetector`, `SpecUpdater` and a `docs-to-spec` CLI with `generate`, `update` and `check`.

### Security

- `@relayfile/adapter-core` requires `minimatch` 11.0.10 or later and `yaml` 2.8.3 or later, so installs can no longer resolve the versions affected by GHSA-3924-r96c-gp9w, GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 and GHSA-48c2-rrv3-qjmp.

## [adapters-r201] - 2026-12-30

### Published packages

- `@relayfile/adapter-linear@0.10.0`

### Added

- `@relayfile/adapter-linear` exports reads of an agent session and an issue delegate, each with the authenticated app user (`viewer`) in the same request: `LINEAR_GET_AGENT_SESSION_QUERY` (an agent session's status, app user, issue with its agent delegate, root comment and most recent replies, and its most recent prompts with signal and body, each list with truncation reported from Linear's page info), `LINEAR_GET_AGENT_SESSION_WITH_ACTIVITY_QUERY` (the same, plus one activity of the session by id) and `LINEAR_GET_ISSUE_DELEGATE_QUERY` (an issue with its assignee and agent delegate). `parseLinearAgentSessionRead` and `parseLinearIssueDelegateRead` turn the responses into small typed results. They never throw, and they report a definite answer only from a complete response: any GraphQL error is a failure that carries Linear's error codes, a requested field that is missing or has the wrong type is `malformed`, and only an explicit `null` on a nullable field means "none". Callers compare the returned ids with the ones they asked for.

## [adapters-r200] - 2026-12-28

### Published packages

- `@relayfile/adapter-core@0.14.0`
- `@relayfile/adapter-linear@0.9.0`
- `@relayfile/adapter-reddit@0.6.0`
- `@relayfile/relay-helpers@0.8.0`

### Breaking

- `@relayfile/adapter-core` no longer contains the docs-to-spec tooling or its `cheerio` dependency (and so no longer installs `css-what`, `domutils` or `parse5`). The `@relayfile/adapter-core/docs` subpath and the `docs-to-spec`, `docs-update` and `docs-check` CLI commands moved to `@relayfile/docs-to-spec`. Mappings with `adapter.source.docs` still load through `generate`, `validate` and `loadServiceSpecFromMapping`, but only when `@relayfile/docs-to-spec` is installed. Docs config and extraction types are still exported from the root entry.
- `@relayfile/adapter-core` no longer installs `@scalar/postman-to-openapi` or `ajv`. Mappings with `source.postman` now need `npm install @scalar/postman-to-openapi@^0.6.0` (an optional peer dependency), and `validateMcpEventDeclaration` / the MCP event catalog generator need `ajv`; both fail with an error naming the package. Runtime entry points are unaffected.

## [adapters-r198] - 2026-12-22

### Published packages

- `@relayfile/adapter-core@0.13.0`
- `@relayfile/adapter-airtable@0.7.0`
- `@relayfile/adapter-asana@0.7.0`
- `@relayfile/azure-blob@0.6.0`
- `@relayfile/adapter-bitbucket@0.9.0`
- `@relayfile/box@0.6.0`
- `@relayfile/adapter-calendly@0.7.0`
- `@relayfile/adapter-clickup@0.7.0`
- `@relayfile/adapter-cloudflare@0.5.0`
- `@relayfile/adapter-confluence@0.6.0`
- `@relayfile/adapter-daytona@0.5.0`
- `@relayfile/adapter-docker-hub@0.5.0`
- `@relayfile/adapter-dropbox@0.6.0`
- `@relayfile/adapter-fathom@0.5.0`
- `@relayfile/adapter-gcp@0.5.0`
- `@relayfile/gcs@0.6.0`
- `@relayfile/adapter-github@0.10.0`
- `@relayfile/adapter-gitlab@0.9.0`
- `@relayfile/gmail@0.6.0`
- `@relayfile/adapter-google-calendar@0.6.0`
- `@relayfile/google-drive@0.6.0`
- `@relayfile/adapter-granola@0.5.0`
- `@relayfile/adapter-hubspot@0.7.0`
- `@relayfile/adapter-intercom@0.7.0`
- `@relayfile/adapter-jira@0.8.0`
- `@relayfile/adapter-linear@0.8.0`
- `@relayfile/adapter-mailgun@0.7.0`
- `@relayfile/adapter-notion@0.9.0`
- `@relayfile/adapter-slack@0.9.0`
- `@relayfile/mcp-events@0.4.0`
- `@relayfile/adapter-mixpanel@0.7.0`
- `@relayfile/adapter-neon@0.5.0`
- `@relayfile/onedrive@0.6.0`
- `@relayfile/adapter-pipedrive@0.7.0`
- `@relayfile/postgres@0.6.0`
- `@relayfile/adapter-posthog@0.4.0`
- `@relayfile/adapter-ramp@0.8.0`
- `@relayfile/adapter-recall@0.5.0`
- `@relayfile/adapter-reddit@0.5.0`
- `@relayfile/redis@0.6.0`
- `@relayfile/relay-helpers@0.7.0`
- `@relayfile/s3@0.6.0`
- `@relayfile/adapter-salesforce@0.7.0`
- `@relayfile/adapter-segment@0.7.0`
- `@relayfile/adapter-sendgrid@0.7.0`
- `@relayfile/sharepoint@0.6.0`
- `@relayfile/adapter-shopify@0.7.0`
- `@relayfile/adapter-shortcut@0.5.0`
- `@relayfile/adapter-stripe@0.7.0`
- `@relayfile/adapter-teams@0.7.0`
- `@relayfile/adapter-telegram@0.4.0`
- `@relayfile/webhook-server@0.7.0`
- `@relayfile/adapter-x@0.6.0`
- `@relayfile/adapter-zendesk@0.9.0`

### Added

- `@relayfile/mcp-events` declares `github.workflow_run` for completed Actions run attempts, with exact SHA/repository selectors, separate delivery and work identities, bounded metadata reads and explicit timestamp provenance.
- `@relayfile/adapter-core` includes declarations owned by the aggregate package in generated discovery without adding a self-dependency; event occurrences may carry an optional work `recordRef`.

### Fixed

- `@relayfile/adapter-github` dates deleted issues and comments by a valid caller arrival timestamp, or leaves occurrence time unknown for the receiving host, preserving source identity and original provider dates in detail.
- `@relayfile/adapter-core` refreshes the GitHub MCP event catalogue revisions for corrected deletion timing.
- `@relayfile/mcp-events` refreshes its GitHub declaration snapshot for corrected deletion timing.
- `@relayfile/adapter-asana` qualify .adapter.md operation rows by declared operations (#307)
- `@relayfile/adapter-asana` declare per-resource writeback operations (#300)
- `@relayfile/adapter-asana` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-asana` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/azure-blob` only advertise declared operations in .adapter.md (#292)
- `@relayfile/azure-blob` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/box` only advertise declared operations in .adapter.md (#292)
- `@relayfile/box` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-clickup` qualify .adapter.md operation rows by declared operations (#307)
- `@relayfile/adapter-clickup` declare create-only operations for nested writeback resources (#299)
- `@relayfile/adapter-clickup` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-clickup` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-confluence` declare per-resource writeback operations (#301)
- `@relayfile/adapter-confluence` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-confluence` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-daytona` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-dropbox` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-dropbox` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-gcp` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/gcs` only advertise declared operations in .adapter.md (#292)
- `@relayfile/gcs` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/gmail` only advertise declared operations in .adapter.md (#292)
- `@relayfile/gmail` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-google-calendar` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-google-calendar` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/google-drive` only advertise declared operations in .adapter.md (#292)
- `@relayfile/google-drive` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-granola` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-granola` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-hubspot` declare per-resource writeback operations (#306)
- `@relayfile/adapter-hubspot` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-hubspot` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-intercom` declare per-resource writeback operations (#308)
- `@relayfile/adapter-intercom` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-intercom` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/onedrive` only advertise declared operations in .adapter.md (#292)
- `@relayfile/onedrive` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-pipedrive` declare per-resource writeback operations (#311)
- `@relayfile/adapter-pipedrive` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-pipedrive` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/postgres` only advertise declared operations in .adapter.md (#292)
- `@relayfile/postgres` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-recall` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/redis` only advertise declared operations in .adapter.md (#292)
- `@relayfile/redis` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/s3` only advertise declared operations in .adapter.md (#292)
- `@relayfile/s3` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-salesforce` declare per-resource writeback operations (#312)
- `@relayfile/adapter-salesforce` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-salesforce` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/sharepoint` only advertise declared operations in .adapter.md (#292)
- `@relayfile/sharepoint` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-shortcut` qualify .adapter.md operation rows by declared operations (#307)
- `@relayfile/adapter-shortcut` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-shortcut` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-teams` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-teams` advertise /discovery prefix for schema and example paths (#288)
- `@relayfile/adapter-telegram` make writeback discovery regeneration produce no diff (#319)
- `@relayfile/adapter-telegram` only advertise declared operations in .adapter.md (#292)
- `@relayfile/adapter-telegram` advertise /discovery prefix for schema and example paths (#288)

## [adapters-r196] - 2026-12-22

### Published packages

- `@relayfile/adapter-core@0.12.1`
- `@relayfile/adapter-github@0.9.1`
- `@relayfile/adapter-gitlab@0.8.1`
- `@relayfile/adapter-jira@0.7.1`
- `@relayfile/adapter-linear@0.7.1`
- `@relayfile/adapter-notion@0.8.1`
- `@relayfile/adapter-slack@0.8.1`
- `@relayfile/mcp-events@0.3.1`

### Fixed

- `@relayfile/adapter-core` exports the 4,096-character record-reference URL limit and omits longer display links during projection, marking the envelope while preserving identity and full detail.
- `@relayfile/adapter-github` bounds full MCP detail by serialized bytes while preserving identifiers, links and matching fields; parent descriptions survive review/comment reads, and deduplication alone does not claim content loss.
- `@relayfile/adapter-slack` bounds MCP message detail and keeps whitespace-only messages with a non-empty summary.
- `@relayfile/adapter-core` enforces the envelope JSON depth bound for detail, retaining independent detail and envelope markers.
- `@relayfile/adapter-jira` uses flat marked detail for ADF records that exceed the envelope nesting limit.
- `@relayfile/adapter-linear` applies the shared JSON depth bound to selected detail.
- `@relayfile/adapter-notion` applies the shared JSON depth bound while preserving its selected-record detail marker.
- `@relayfile/adapter-gitlab` applies the shared JSON depth bound to selected detail.
- `@relayfile/mcp-events` publishes the revised detail/reference limits and checks oversized and degenerate v2 envelopes for every event.

## [adapters-r194] - 2026-12-22

### Published packages

- `@relayfile/adapter-core@0.12.0`
- `@relayfile/adapter-github@0.9.0`
- `@relayfile/adapter-gitlab@0.8.0`
- `@relayfile/adapter-jira@0.7.0`
- `@relayfile/adapter-linear@0.7.0`
- `@relayfile/adapter-notion@0.8.0`
- `@relayfile/adapter-slack@0.8.0`
- `@relayfile/mcp-events@0.3.0`

### Added

- `@relayfile/mcp-events` expands the generated executable registry to ten GitHub, Slack, Notion, Linear, Jira and GitLab events.
- `@relayfile/adapter-linear` adds MCP declarations for issue and comment activity supported by its webhook normalizer.
- `@relayfile/adapter-jira` adds MCP declarations for issue and comment activity with explicit issue/project filters, retaining parent issue, changelog and timestamp metadata in normalized callbacks.
- `@relayfile/adapter-gitlab` adds MCP merge-request activity declarations and namespace/project filtering.
- `@relayfile/adapter-core` publishes declarative MCP matching rules, monotonic field metadata and shared envelope limits with versioned catalogue drift checks.
- `@relayfile/adapter-core` exports one whole-detail byte-bound helper that preserves metadata and cuts designated text only at code-point boundaries.
- `@relayfile/mcp-events` exposes the same matching data and limits and evaluates rules through its single registry.
- `@relayfile/adapter-notion` bounds complete serialized MCP detail to 64 KiB through the shared helper, preserving delivery identity, metadata and JSON escapes.
- `@relayfile/adapter-github` expand providers with shared envelope policy (#345)
- `@relayfile/adapter-github` publish matching data and envelope limits (#347)

### Changed

- `@relayfile/mcp-events` carries adapter summary-truncation provenance into the envelope marker, independently of detail truncation.
- `@relayfile/adapter-slack` matches resolved/native channel IDs and declares mention as the sole boolean upgrade field.

### Fixed

- `@relayfile/adapter-core` refuses the reserved `truncated` provider field before MCP envelope projection, keeping the root marker outside matching fields and quotas.
- `@relayfile/adapter-jira` reports edits to already-completed issues as updates when their changelog contains no status or resolution transition.
- `@relayfile/adapter-core` raises MCP lists to 128 items and projects over-length non-matching display strings out of fields while retaining full detail and matching values.
- `@relayfile/adapter-core` bounds selected detail-prefix probes before materializing code points for large inputs.
- `@relayfile/adapter-notion` preserves full URLs in detail instead of clipping them; publishers omit over-length URL fields with a truncation marker.
- `@relayfile/mcp-events` release tooling applies first-release holds consistently to legacy missing-package selection.
- `@relayfile/mcp-events` missing-package releases retain the full internal dependency set when bumping versions, so artifact verification has every required tarball.

## [adapters-r191] - 2026-12-22

### Published packages

- `@relayfile/adapter-core@0.11.0`
- `@relayfile/adapter-github@0.8.0`
- `@relayfile/adapter-notion@0.7.0`
- `@relayfile/adapter-slack@0.7.0`
- `@relayfile/mcp-events@0.2.0`

### Added

- `@relayfile/mcp-events` adds a generated aggregate registry with executable provider parsers/matchers, versioned discovery snapshots, typed provider hooks and one dependency for consumers. Release artifacts are installed and imported before publishing.
- `@relayfile/adapter-core` adds next-steps/source metadata and aggregate registry/dependency drift checks to MCP catalogue generation.
- `@relayfile/adapter-github` adds runtime-neutral MCP declarations for pull-request activity, plain issues/comments and branch creation/updates/deletion from push webhooks.
- `@relayfile/adapter-slack` adds the Slack message MCP declaration with native app-mention and connection filters, preserving stable message dedupe identity.
- `@relayfile/adapter-notion` adds the Notion page update MCP declaration with page/database/connection filters and fetched-page detail.
- `@relayfile/adapter-core` publishes the generated provider MCP catalogue alongside executable provider declarations.
- `@relayfile/adapter-core` adds the runtime-neutral MCP event declaration contract and versioned catalogue generator with build-gate drift checks.

## [adapters-r190] - 2026-12-13

### Published packages

- `@relayfile/adapter-core@0.10.0`
- `@relayfile/adapter-zendesk@0.8.0`

### Added

- `@relayfile/adapter-zendesk` adds `zendeskLayoutPromptFile()`, which returns a provider-specific `/zendesk/LAYOUT.md` descriptor (tree, envelope, writeback drafts and receipts, querying examples) for callers to register; the adapter does not write it to mounts itself. Exported from the root and `./layout-prompt`.
- `@relayfile/adapter-zendesk` adds `emitZendeskAuxiliaryFiles()` for sync callers. It writes `/zendesk/_index.json`, a `_index.json` for tickets, users and organizations (each row has `canonicalPath`; rows are sorted by `updated` descending and capped at the 5,000 most recently updated, `ZENDESK_INDEX_MAX_ROWS`), and pointer aliases for tickets only: `by-id`, `by-state`, `by-assignee`, `by-creator` (requester) and `by-priority`. Users and organizations get no aliases, because their canonical `<id>.json` already is the id lookup. Ticket pointers carry their bucket keys, so when a ticket changes bucket or is deleted its old aliases are removed, even for tickets past the index cap. The adapter also adds index and alias path-mapper helpers, a `layoutManifest`, and a `support` row in the digest category matrix. `/zendesk/LAYOUT.md` now documents the indexes and aliases and links each writeback `.schema.json`. Cloud must call the emitter from Zendesk sync and resync to backfill indexes.

### Removed

- `@relayfile/adapter-zendesk` disables delete writeback for tickets, users and organizations. Sync now mirrors the whole Zendesk account, so `rm` of a mirrored file must never delete a customer record: `resolveDeleteRequest` throws for canonical ids and `resources` no longer advertises `delete`. Consumers must bump to this version for the adapter guard to apply (relayfile-cloud also refuses Zendesk deletes at path eligibility). Retire tickets with a status update instead.

## [adapters-r188] - 2026-12-11

### Published packages

- `@relayfile/adapter-core@0.9.0`
- `@relayfile/adapter-zendesk@0.7.0`

### Added

- `@relayfile/adapter-zendesk` ticket writebacks now accept an inline `requester` (`email`, `name`, optional `locale_id`) and `email_ccs` (each with `user_email` or `user_id`), so an agent can open a ticket for a contact by email and send its first public reply in one write, without creating the user first. Malformed requesters, CC entries, comments without a body, and CC changes combined with an internal note are rejected before reaching Zendesk. Ticket and comment schemas also declare the `idempotencyKey` that Relayflows helpers (`f.zendesk.*.write`) add to every write; it is never forwarded to Zendesk.

### Fixed

- `@relayfile/adapter-core` updates minimatch to 11.0.9 for safer glob matching and declares Node.js 22 or newer, matching its existing Postman converter dependency.

## Historical notes through 2026-11-11

These entries were recorded before automated release tracking.

### Fixed

- `@relayfile/relay-helpers` collection reads now return immediate canonical directory records alongside flat JSON records, exclude `_index.json`, and read GitLab merge requests from their canonical collection while retaining existing draft write paths.
- `@relayfile/adapter-gitlab` helper writebacks no longer send the transport-only `idempotencyKey` to GitLab, treat `draft-…` note names as creates, and reject unsafe project paths.
- `@relayfile/adapter-gitlab` helper writeback paths now preserve project namespace and subgroup separators, matching the adapter's mounted project directories.

### Added

- `@relayfile/adapter-gitlab/writeback` exports `isGitLabWritebackPath` so queue admission can share the provider resolver's supported operations and path validation.
- `@relayfile/adapter-gitlab` declares project/personal and group access token connection aliases for the existing GitLab event and filesystem contract.
- `@relayfile/adapter-cloudflare` now maps hourly per-script Workers error rollups (`CloudflareWorkerErrorRollup`) to `/cloudflare/workers/errors/<script>/<YYYY-MM-DD>/<HH>.json`, with complete per-script (by date) and per-day (by hour) `_index.json` files, a root `/cloudflare/workers/errors/_index.json` pointing at each script's latest rollup, round-trippable path and id helpers, a read-only discovery schema, digest naming, and `LAYOUT.md` guidance. Consumers must bump the dependency and wire the new sync model to materialize it.
- `@relayfile/adapter-bitbucket` now emits sorted root and resource indexes with stable record aliases, documents canonical paths and terminal states in `LAYOUT.md`, and excludes retired native Issues from writable discovery while preserving historical issue records.
- `@relayfile/adapter-slack` now exports `slackChannelIdFromPathSegment` so channel-scoped watch matchers and writeback share ID recovery across current, legacy, and bare channel paths.
- `@relayfile/adapter-linear` now owns cursor-safe AgentActivity reconciliation so consumers can prevent duplicate terminal activities after ambiguous provider writes.
- `@relayfile/adapter-github/webhook-identity` now exports fail-closed check-run pull-request identity parsing for API and HTML URLs, including repository ownership validation for webhook consumers.
- `@relayfile/adapter-gitlab` now creates issues, branches, and merge requests from file-native drafts; accepts or closes/reopens merge requests through canonical sidecars; and publishes schemas, examples, catalog paths, and `LAYOUT.md` guidance for every supported GitLab writeback route.
- `@relayfile/adapter-github` now declares and routes pull-request `ready_for_review`, `labeled`, and `unlabeled` webhooks so review flows can wake on draft and policy-label transitions.
- `@relayfile/adapter-github` and the core GitHub mapping now declare `check_run` and `issue_comment` webhook keys, so consumers that read the mapping's `webhooks:` block can subscribe to CI check completions and issue/PR conversation comments.
- `@relayfile/adapter-github` now exports a cursor-resumable pull-index convergence primitive that backfills `headRef` with one GitHub list request per invocation and no per-record metadata, file, or diff fetches.
- `@relayfile/adapter-linear` now materializes `/linear/issues/by-project/<project-id>/<identifier>.json` aliases so project-scoped consumers can avoid mounting the full issue tree. The path mapper and generated `LAYOUT.md` contract expose the new lookup; existing mounts must resync to materialize and discover it.
- `@relayfile/adapter-ramp` now provides read-only Ramp finance materialization with canonical bill, purchase-order, item-receipt, vendor-agreement, transaction, reimbursement, receipt, vendor, transfer, repayment, dimension, and accounting paths; stable indexes and aliases; a generated `LAYOUT.md` contract; Hookdeck-aware inbound declarations; webhook normalization and signature verification; and digest-visible lifecycle classification. Existing consumers must resync to materialize and discover the new canonical paths and layout contract.
- `@relayfile/adapter-granola` now publishes Granola's current `note.generated`, `note.edited`, and `note.access_granted` webhook events in the known-trigger catalog, replacing the stale `recording.created` label so autocomplete and lint match upstream webhook semantics.
- `@relayfile/adapter-posthog` now provides read-only project-scoped materialization with canonical slug-and-ID paths, stable indexes and aliases, alert webhook normalization, digest visibility, and generated trigger and scope-key catalogs.
- `@relayfile/adapter-core/inbound` now publishes a version-hashed, provider-owned Nango/Hookdeck capability catalog, deterministic cross-runtime `logicalEventKey`, and exact golden vectors; incomplete Nango sync-page identities are rejected, and GitLab Hookdeck prefers `x-gitlab-event-uuid` before falling back to the Hookdeck delivery id.
- `@relayfile/gmail/identity` now declares `gmail` + `/gmail` as canonical, publishes `google-mail` provider/path migration aliases, and keeps compatibility digests readable across both roots while canonical resyncs drain legacy mounts.
- `@relayfile/gmail` now resolves draft writeback to Gmail's drafts API instead of collapsing it onto `messages.modify`: creates `POST` to `/gmail/v1/users/{account}/drafts`, updates `PUT` to `/gmail/v1/users/{account}/drafts/{draftId}`, and deletes address the draft id. `parseRelayfilePath` recognizes `drafts` under both the rootless (`/gmail/drafts/<id>.json`) and account-scoped (`/gmail/<account>/drafts/<id>.json`) forms across canonical and legacy roots.
- `@relayfile/gmail` now exports an additive, pure `/gmail` control contract for Cloud's Relayfile-first Gmail mount. It owns the bounded 13-action agent surface, canonical and by-id target resolution, payload fingerprints, minimum authorization/DWD requirements, and an explicit operator-only boundary; it neither executes nor persists Gmail writes.
- `@relayfile/adapter-github` can now backfill bounded repository commit history into a discoverable, newest-first `commits/_index.json` with canonical commit metadata paths, while push webhooks keep that index current.
- `@relayfile/relay-helpers` now exposes a process-scoped final-write authorizer that can deny or redirect every generic and bespoke helper write after explicit transport selection, preventing authored transports from bypassing immutable local preview policy.
- `@relayfile/relay-helpers` now exports an injectable `RelayTransport` and side-effect-free `PreviewTransport` with deterministic simulated receipts, seeded reads, process-scoped binding for existing no-argument clients, and cross-write thread-reference recording.
- Add authenticated GitHub pull-request create, ref push/update, and pull-request close writeback resources, selectable app/user PR authorship, plus live fail-closed merge-gate metadata on mounted pull requests.

### Breaking

- `@relayfile/adapter-core` build-time imports move to `/docs`, `/ingest`, and `/generate`, keeping crawlers and YAML/Postman tooling out of runtime bundles.

- Writeback creation is now file-native. The reserved `new.json` create path is no longer special; create operations happen when an agent writes a valid JSON document to any non-canonical filename in a writable resource directory.
- Writeback dispatch is keyed by each resource's declared canonical `idPattern`: canonical `<id>.json` paths edit existing records, non-canonical filenames create new records, and deleting canonical files requests provider-side deletion.

### Migration

- See `docs/migration/file-native-writeback.md` for the new read/edit/create/delete contract, schema discovery flow, writeback status surface, and per-adapter draft filename examples.
- See `docs/migration/new-json-callers.md` for the Cloud and demo caller scan that identifies `new.json` write paths to migrate.

### Fixed

- `@relayfile/adapter-jira` project create writeback now accepts the required project `key`; previously every project create was rejected as writing a read-only field.
- Generated `.adapter.md` discovery docs now list `.schema.json` and `.create.example.json` at their real `/discovery/<provider>/...` mount paths instead of unprefixed live-resource paths that 404.
- `@relayfile/adapter-shortcut` now keeps supported story and epic actions from bundled webhook deliveries that also contain unsupported Shortcut entities, and exposes skipped event types for delivery diagnostics. **Breaking (0.2.0):** `ShortcutNormalizedWebhook` gains a required `skippedEventTypes: string[]`; consumers that construct the type by hand must supply it (`normalizeShortcutWebhook` always does).
- `@relayfile/adapter-github` pull-index convergence now fails closed when a page cannot be persisted and reports fetched versus persisted row counts separately, preventing exhausted CAS writes from appearing complete.
- `@relayfile/adapter-linear` issue creates now accept synced `team.id` and label ids directly, resolve `team.key`/`team.name` plus label names through mounted team/label indexes, and keep explicit `teamId`/`labelIds` authoritative; adapter-core now enforces the schema's at-least-one team reference.
- `@relayfile/adapter-github` now backfills label names into legacy issue `_index.json` rows from materialized issue artifacts, keeping label-filtered consumers on the index-only path.
- `@relayfile/adapter-core` direct HTTP create-draft writes now reuse the mount daemon's content identity, so a later mount echo coalesces onto the original revision and writeback operation instead of making its receipt context unreadable.
- `@relayfile/relay-helpers` GitHub and Linear create helpers now return a discriminated `confirmed`/`pending`/`dropped` result, preserve late-receipt writes as non-throwing `pending`, and never disguise a Relayfile draft path as a provider URL.
- `@relayfile/relay-helpers` final-write policies now compose monotonically in shared async scopes: authored rebinding cannot relax an outer denial or replace its canonical preview transport, overlapping Runs can be isolated, and out-of-order cleanup cannot resurrect stale policy.
- `@relayfile/relay-helpers` now names its rich recorded transport action `TransportPreviewAction`, matching the cross-package ownership boundary; the former `PreviewAction` export remains as a deprecated compatibility alias and does not claim the provider-neutral runtime type.
- GitHub ref writebacks now surface the nested provider `object.sha` as their receipt id, and pull-request creates use the PR number, so file-native callers can confirm both operations against canonical provider identities.
- `@relayfile/relay-helpers` now delegates Reddit subreddit parameters to `@relayfile/adapter-reddit`'s `normalizeSubreddit` helper, preserving lowercase canonical paths and optional `r/` prefixes while rejecting empty normalized values.
- Direct HTTP write admission now honors `Retry-After` up to 30 seconds for `workspace_busy` / `write_admission_limit` responses in the SDK's existing four-attempt retry layer, while preserving the prior two-second cap for other retryable responses. Implicit defaults are three seconds for receipt polling and 90 seconds for admission; an explicit `writebackTimeoutMs` bounds each phase independently, with `0` leaving admission unbounded and receipt polling disabled.

### Added

- GitHub pull indexes now surface `merged` and `mergedAt` across webhook, direct, and bulk ingestion paths so time-windowed consumers can identify merged pull requests without opening every `meta.json`.
- Linear now exports a dependency-free `@relayfile/adapter-linear/planner-contract` subpath for Worker-safe Nango model normalization and workflow-state path planning.
- Added the Telegram adapter with typed path helpers, rich Bot API writeback resources for messages, reactions, callback answers, inline answers, commands, and menu buttons, plus optional event-sourced conversation history layout and discovery metadata.
- `normalizeWritebackStatus(result, entry?)` + `NormalizedWritebackState` (incl. `'no_receipt'`) and `NormalizedWritebackStatus` in `@relayfile/adapter-core` (and re-exported from the `vfs-client` subpath). Bridges high-level `WritebackResult` (receipt present/absent) with low-level `WritebackStatusEntry` outcomes. First-class support for agent debuggability (writeback no-receipt, W6) so runtime wrappers and terminal status taxonomies share a stable enum without per-adapter code. See updated `WritebackOutcome` and docs.
