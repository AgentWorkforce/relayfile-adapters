export const ZENDESK_LAYOUT_PROMPT = `# Zendesk Mount Layout

Always run \`ls\` before constructing a path. Zendesk records use the provider's numeric id as the filename (\`<id>.json\`); there is no \`__\` slug joiner yet, so inspect the live directory instead of guessing a name. An empty resource directory only means nothing has synced or been written yet.

## Tree

\`/zendesk/LAYOUT.md\` is this guide.
\`/zendesk/tickets/<ticketId>.json\` is the canonical ticket record.
\`/zendesk/tickets/<ticketId>/comments/<commentId>.json\` holds a ticket's comments. They are child records, not canonical tickets.
\`/zendesk/users/<userId>.json\` is the canonical user record.
\`/zendesk/organizations/<organizationId>.json\` is the canonical organization record.

## Indexes

This adapter does not emit \`_index.json\` files today. List the resource directory and read records directly.

## Aliases

None today: there are no \`by-*\` subtrees. Canonical paths are \`/zendesk/<resource>/<id>.json\`, so the id is already the lookup key.

## Writeback

- Create a ticket: write JSON to a non-canonical filename such as \`/zendesk/tickets/reschedule TEST-1.json\` with \`{ "subject", "requester": { "email", "name" }, "comment": { "body", "public": true }, "tags" }\`. The draft is rewritten as a receipt \`{ "created": "<id>", "path", "url" }\`.
- Update a ticket or user: write mutable fields to \`/zendesk/<resource>/<id>.json\`. Delete: \`rm\` it.
- Reply on a ticket: write \`{ "body", "public" }\` to a new filename under \`/zendesk/tickets/<ticketId>/comments/\`.

Schemas and create examples live under \`/discovery/zendesk/\`.

## JSONL And Querying

Zendesk does not emit JSONL in this adapter today.

\`\`\`bash
ls /zendesk/tickets
jq '{id, subject, status}' /zendesk/tickets/*.json
jq -r 'select(.status == "open") | .id' /zendesk/tickets/*.json
ls /zendesk/tickets/<ticketId>/comments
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
