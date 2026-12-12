export const ZENDESK_LAYOUT_PROMPT = `# Zendesk Mount Layout

Always run \`ls\` before constructing a path. Zendesk records use the provider's numeric id as the filename (\`<id>.json\`); there is no \`__\` slug joiner yet, so inspect the live directory instead of guessing a name. An empty resource directory only means nothing has synced or been written yet.

## Tree

\`/zendesk/LAYOUT.md\` is this guide.
\`/zendesk/tickets/<ticketId>.json\` is the canonical ticket record. Its comments are embedded in the ticket's \`comments\` array when the source payload carries them; ingestion writes no per-comment files.
\`/zendesk/tickets/<ticketId>/comments/\` is a write-only create target for public replies and internal notes.
\`/zendesk/users/<userId>.json\` is the canonical user record.
\`/zendesk/organizations/<organizationId>.json\` is the canonical organization record.

Webhook-ingested records wrap provider fields in an envelope with \`provider\`, \`objectType\`, \`objectId\`, \`deleted\`, and \`payload\` (the Zendesk fields). Query through \`(.payload // .)\` so envelope and flat records both work.

## Indexes

This adapter does not emit \`_index.json\` files today. List the resource directory and read records directly.

## Aliases

None today: there are no \`by-*\` subtrees. Canonical paths are \`/zendesk/<resource>/<id>.json\`, so the id is already the lookup key.

## Writeback

- Create a ticket: write JSON to a non-canonical filename such as \`/zendesk/tickets/reschedule-TEST-1.json\`:
  \`{ "subject": "Delivery rescheduled", "requester": { "email": "buyer@example.com", "name": "Buyer" }, "comment": { "body": "Your delivery moved to Dec 15.", "public": true }, "tags": ["reschedule"] }\`.
  The draft is rewritten in place as a receipt such as \`{ "created": 12345, "id": "12345", "externalId": "12345", "path": "/zendesk/tickets/reschedule-TEST-1.json", "url": "https://example.zendesk.com/agent/tickets/12345" }\`. \`path\` is the draft's own path; the canonical record lands at \`/zendesk/tickets/<created>.json\` once sync or a webhook delivers it.
- Update a ticket or user: write only the fields you are changing, such as \`{ "status": "solved" }\`, to \`/zendesk/<resource>/<id>.json\`. Writing back the whole synced record is rejected because \`id\`, \`url\` and \`_webhook\` are read-only.
- Deletes are disabled. \`rm\` of a ticket, user or organization file never deletes it in Zendesk: the writeback fails permanently, and the file stays missing from the mount until the record next changes or the provider is resynced. To retire a ticket, set its status, for example \`{ "status": "closed" }\`.
- Reply on a ticket: write \`{ "body": "Thanks, we are on it.", "public": true }\` to a non-numeric filename such as \`/zendesk/tickets/12345/comments/reply-draft.json\`. A numeric filename is treated as an update, which comments do not support.

Schemas and create examples live under \`/discovery/zendesk/\`.

## JSONL And Querying

Zendesk does not emit JSONL in this adapter today. The \`*.json\` glob also matches create receipts and \`deleted: true\` tombstones, so the \`jq\` examples filter both out; the raw \`grep\` example does not.

\`\`\`bash
ls /zendesk/tickets
jq 'select(.deleted != true and .created == null) | (.payload // .) | {id, subject, status}' /zendesk/tickets/*.json
jq -r 'select(.deleted != true) | (.payload // .) | select(.status == "open") | .id' /zendesk/tickets/*.json
jq '(.payload // .).comments // [] | length' /zendesk/tickets/12345.json
grep -l '"reschedule"' /zendesk/tickets/*.json
\`\`\`
`;

export function zendeskLayoutPromptFile() {
  return {
    path: '/zendesk/LAYOUT.md',
    contentType: 'text/markdown; charset=utf-8' as const,
    content: ZENDESK_LAYOUT_PROMPT.endsWith('\n') ? ZENDESK_LAYOUT_PROMPT : `${ZENDESK_LAYOUT_PROMPT}\n`,
  };
}
