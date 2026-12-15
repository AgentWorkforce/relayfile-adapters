import { parseZendeskConnectionPath } from './path-mapper.js';

export interface AdapterResourceConfig {
  readonly name: string;
  readonly path: string;
  readonly pathPattern: RegExp;
  readonly idPattern: RegExp;
  readonly schema: string;
  readonly createExample?: string;
  readonly operations?: readonly AdapterResourceOperation[];
}

export type AdapterResourceOperation = "create" | "update" | "delete";

export const resources = [
  {
    name: "comments",
    path: "/zendesk/tickets/{ticketId}/comments",
    pathPattern: /^\/zendesk\/(?:connections\/[^\/]+\/)?tickets\/[^\/]+\/comments(?:\/[^\/]+(?:\.json)?)?$/,
    idPattern: /^\d+$/,
    schema: "discovery/zendesk/tickets/{ticketId}/comments/.schema.json",
    createExample: "discovery/zendesk/tickets/{ticketId}/comments/.create.example.json",
    operations: ["create"],
  },
  {
    name: "tickets",
    path: "/zendesk/tickets",
    pathPattern: /^\/zendesk\/(?:connections\/[^\/]+\/)?tickets(?:\/[^\/]+(?:\.json)?)?$/,
    idPattern: /^\d+$/,
    schema: "discovery/zendesk/tickets/.schema.json",
    createExample: "discovery/zendesk/tickets/.create.example.json",
    operations: ["create","update"],
  },
  {
    name: "users",
    path: "/zendesk/users",
    pathPattern: /^\/zendesk\/(?:connections\/[^\/]+\/)?users(?:\/[^\/]+(?:\.json)?)?$/,
    idPattern: /^\d+$/,
    schema: "discovery/zendesk/users/.schema.json",
    createExample: "discovery/zendesk/users/.create.example.json",
    operations: ["create","update"],
  },
] as const satisfies readonly AdapterResourceConfig[];

export function findResourceByPath(path: string): AdapterResourceConfig | undefined {
  const normalizedPath = parseZendeskConnectionPath(path.endsWith(".json") ? path : path.replace(/\/$/, "")).path;
  return resources.find((resource) => resource.pathPattern.test(normalizedPath));
}
