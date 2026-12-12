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
      aliasSegments: ['by-id'],
      writebackResources: [{ path: 'zendesk/users', schemaId: 'zendesk/user' }],
    },
    {
      path: 'zendesk/organizations',
      title: 'Organizations',
      materialization: 'eager',
      aliasSegments: ['by-id'],
      writebackResources: [],
    },
  ],
});
