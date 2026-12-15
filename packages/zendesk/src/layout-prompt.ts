export const ZENDESK_LAYOUT_PROMPT = `# Zendesk Mount Layout

The default connection retains /zendesk/tickets, /zendesk/users and /zendesk/organizations. Named connections use /zendesk/connections/<percent-encoded-connection-id>/ with the same records, _index.json and by-* tree below that root. Follow canonicalPath in that tree; never use a default-connection pointer for a named account.

Always run \`ls\` before constructing a path. Zendesk records use the provider's numeric id as the filename (\`<id>.json\`); there is no \`__\` slug joiner yet, so inspect the live directory instead of guessing a name. An empty resource directory only means nothing has synced or been written yet.

## Tree

\`/zendesk/LAYOUT.md\` is this guide.
\`/zendesk/tickets/<ticketId>.json\` is the canonical ticket record. Its comments are embedded in the ticket's \`comments\` array when the source payload carries them; ingestion writes no per-comment files.
\`/zendesk/tickets/<ticketId>/comments/\` is a write-only create target for public replies and internal notes.
\`/zendesk/users/<userId>.json\` is the canonical user record.
\`/zendesk/organizations/<organizationId>.json\` is the canonical organization record.

Webhook-ingested records wrap provider fields in an envelope with \`provider\`, \`objectType\`, \`objectId\`, \`deleted\`, and \`payload\` (the Zendesk fields). Query through \`(.payload // .)\` so envelope and flat records both work.

## Indexes

\`/zendesk/_index.json\` lists the resource roots whose indexes exist. It is add-only, so a root stays listed after its last record is deleted, and its index is then \`[]\`. \`/zendesk/tickets/_index.json\`, \`/zendesk/users/_index.json\` and \`/zendesk/organizations/_index.json\` list synced records, sorted by \`updated\` descending and capped at the 5,000 most recently updated per resource. Older records stay reachable through their canonical path, and older tickets also through their \`by-*\` aliases; users and organizations have no aliases. Ticket rows use:

\`\`\`json
{ "id": "12345", "title": "Delivery rescheduled", "updated": "2026-12-01T09:30:00Z", "canonicalPath": "/zendesk/tickets/12345.json", "status": "open", "priority": "high", "assignee_id": "901", "requester_id": "902", "organization_id": "903", "tags": ["reschedule"] }
\`\`\`

User rows add \`email\`, \`role\`, \`organization_id\` and \`active\`; organization rows add \`domain_names\`. Indexes are written by sync, so a record created by writeback appears once sync or a webhook delivers it.

## Aliases

Canonical paths are \`/zendesk/<resource>/<id>.json\`. Only tickets have aliases. Alias files are minimal pointers such as \`{ "id": "12345", "canonicalPath": "/zendesk/tickets/12345.json", "title": "Delivery rescheduled", "status": "open" }\`: read the alias, then follow \`canonicalPath\`. They never copy the record body. Ticket pointers also carry \`status\`, \`priority\`, \`assignee_id\` and \`requester_id\` when set.

- By id: \`/zendesk/tickets/by-id/<id>.json\`. It repeats the canonical name on purpose: it holds the ticket's alias keys, so stale aliases are removed even for tickets past the index cap. Users and organizations have no aliases; read \`/zendesk/users/<id>.json\` or \`/zendesk/organizations/<id>.json\` directly.
- By state: \`/zendesk/tickets/by-state/<status>/<id>.json\` (\`new\`, \`open\`, \`pending\`, \`hold\`, \`solved\`, \`closed\`, or \`unknown\` when a record has no status).
- By assignee: \`/zendesk/tickets/by-assignee/<assigneeId>/<id>.json\`, or \`unassigned\`.
- By creator: \`/zendesk/tickets/by-creator/<requesterId>/<id>.json\` (the Zendesk requester).
- By priority: \`/zendesk/tickets/by-priority/<priority>/<id>.json\`, or \`no-priority\`.

Aliases are keyed by id, so they never collide. When a ticket changes bucket, sync removes the old alias. Indexes and aliases are sync-owned: never write to them. A write to \`/zendesk/tickets/_index.json\` is a non-canonical filename, so it would be read as a new-ticket draft.

## Writeback

- Create a ticket: write JSON to a non-canonical filename such as \`/zendesk/tickets/reschedule-TEST-1.json\`:
  \`{ "subject": "Delivery rescheduled", "requester": { "email": "buyer@example.com", "name": "Buyer" }, "comment": { "body": "Your delivery moved to Dec 15.", "public": true }, "tags": ["reschedule"] }\`.
  The draft is rewritten in place as a receipt such as \`{ "created": 12345, "id": "12345", "externalId": "12345", "path": "/zendesk/tickets/reschedule-TEST-1.json", "url": "https://example.zendesk.com/agent/tickets/12345" }\`. \`path\` is the draft's own path; the canonical record lands at \`/zendesk/tickets/<created>.json\` once sync or a webhook delivers it.
- Update a ticket or user: write only the fields you are changing, such as \`{ "status": "solved" }\`, to \`/zendesk/<resource>/<id>.json\`. Writing back the whole synced record is rejected because \`id\`, \`url\` and \`_webhook\` are read-only.
- Deletes are disabled. \`rm\` of a ticket, user or organization file never deletes it in Zendesk: the delete is refused and nothing is sent to Zendesk. To retire a ticket, set its status, for example \`{ "status": "closed" }\`.
- Reply on a ticket: write \`{ "body": "Thanks, we are on it.", "public": true }\` to a non-numeric filename such as \`/zendesk/tickets/12345/comments/reply-draft.json\`. A numeric filename is treated as an update, which comments do not support.

Schemas and create examples live under \`/discovery/zendesk/\`: \`/discovery/zendesk/tickets/.schema.json\`, \`/discovery/zendesk/users/.schema.json\` and \`/discovery/zendesk/tickets/{ticketId}/comments/.schema.json\`, each with a sibling \`.create.example.json\`.

## JSONL And Querying

Zendesk does not emit JSONL in this adapter today. Prefer the indexes: they hold only synced records. The \`*.json\` glob also matches create receipts and \`deleted: true\` tombstones, so the glob \`jq\` example filters both out, along with \`_index.json\`, which is an array.

\`\`\`bash
ls /zendesk/tickets/by-state/open
jq -r '.[] | select(.status == "open") | "\\(.id) \\(.title)"' /zendesk/tickets/_index.json
jq -r '.[] | select(.tags // [] | index("reschedule")) | .canonicalPath' /zendesk/tickets/_index.json
jq -r '.[] | select(.email == "buyer@example.com") | .id' /zendesk/users/_index.json
jq '(.payload // .) | {id, subject, status}' "$(jq -r .canonicalPath /zendesk/tickets/by-id/12345.json)"
jq 'select(type == "object" and .deleted != true and .created == null) | (.payload // .) | {id, subject, status}' /zendesk/tickets/*.json
\`\`\`
`;

export function zendeskLayoutPromptFile() {
  return {
    path: '/zendesk/LAYOUT.md',
    contentType: 'text/markdown; charset=utf-8' as const,
    content: ZENDESK_LAYOUT_PROMPT.endsWith('\n') ? ZENDESK_LAYOUT_PROMPT : `${ZENDESK_LAYOUT_PROMPT}\n`,
  };
}
