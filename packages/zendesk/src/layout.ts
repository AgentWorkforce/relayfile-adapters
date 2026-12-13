import type { LayoutManifestProvider as CoreLayoutManifestProvider } from '@relayfile/adapter-core';

export type {
  LayoutManifest,
  LayoutManifestProvider,
  LayoutResourceManifest,
  MaterializationMode,
  WritebackResourceManifest,
} from '@relayfile/adapter-core';

export const layoutManifest: CoreLayoutManifestProvider = () => ({
  provider: 'zendesk',
  filenameConvention: '<id>.json keyed by the Zendesk numeric id; by-* aliases are minimal pointers',
  aliasSegments: ['by-assignee', 'by-creator', 'by-id', 'by-priority', 'by-state'],
  resources: [
    {
      path: 'zendesk/tickets',
      title: 'Tickets',
      materialization: 'eager',
      // by-id repeats the canonical <id>.json name, but is kept on purpose: it
      // carries a ticket's alias keys so the emitter can remove stale grouped
      // aliases for tickets past the index cap.
      aliasSegments: ['by-id', 'by-state', 'by-assignee', 'by-creator', 'by-priority'],
      writebackResources: [
        { path: 'zendesk/tickets', schemaId: 'zendesk/ticket' },
        { path: 'zendesk/tickets/{ticketId}/comments', schemaId: 'zendesk/comment' },
      ],
    },
    {
      path: 'zendesk/users',
      title: 'Users',
      materialization: 'eager',
      // The canonical /zendesk/users/<id>.json already is the id lookup.
      aliasSegments: [],
      writebackResources: [{ path: 'zendesk/users', schemaId: 'zendesk/user' }],
    },
    {
      path: 'zendesk/organizations',
      title: 'Organizations',
      materialization: 'eager',
      aliasSegments: [],
      writebackResources: [],
    },
  ],
});
