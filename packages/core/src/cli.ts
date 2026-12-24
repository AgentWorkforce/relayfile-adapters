#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import YAML from "yaml";
import {
  detectDrift,
  generateAdapterModule,
  generateTypeDefinitions,
  writeTriggerCatalog,
  writeScopeKeyCatalog,
  writeWritebackPathCatalog,
  writeInboundCapabilityCatalog,
  writeMcpEventCatalog,
} from "@relayfile/adapter-core/generate";
import {
  loadServiceSpecFromMapping,
  loadMappingSpec,
  validateMappingSpec,
  type ServiceSpec,
} from "@relayfile/adapter-core/ingest";
import type { MappingSpec } from "./spec/types.js";

async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  const flags = parseFlags(args);

  switch (command) {
    case "generate":
      await handleGenerate(flags);
      return;
    case "validate":
      await handleValidate(flags);
      return;
    case "drift":
      await handleDrift(flags);
      return;
    case "init":
      await handleInit(flags);
      return;
    case "docs-to-spec":
    case "docs-update":
    case "docs-check":
      throw new Error(movedDocsCommand(command));
    case "triggers":
      await handleTriggers(args);
      return;
    case "scope-keys":
      await handleScopeKeys(args);
      return;
    case "writeback-paths":
      await handleWritebackPaths(args);
      return;
    case "mcp-events":
      await handleMcpEvents(args);
      return;
    case "inbound":
      await handleInbound(args);
      return;
    case "help":
    case undefined:
      printHelp();
      return;
    default:
      throw new Error(`Unknown command "${command}"`);
  }
}

async function handleGenerate(flags: Record<string, string | boolean>): Promise<void> {
  const specPath = requireString(flags.spec, "--spec is required");
  const outdir = requireString(flags.outdir, "--outdir is required");
  const mappingSpec = await loadMappingSpec(specPath);
  const cwd = dirname(resolve(specPath));
  const serviceSpec = await loadServiceSpecFromMapping(mappingSpec, cwd);
  const validation = validateMappingSpec(mappingSpec, serviceSpec);

  if (!validation.valid) {
    throw new Error(renderValidation(validation.issues));
  }

  const adapterCode = generateAdapterModule(mappingSpec, serviceSpec);
  const typesCode = generateTypeDefinitions(serviceSpec);
  const outputDir = resolve(outdir);

  await mkdir(outputDir, { recursive: true });
  await writeFile(resolve(outputDir, "adapter.generated.ts"), adapterCode);
  await writeFile(resolve(outputDir, "types.generated.ts"), typesCode);
  await writeFile(
    resolve(outputDir, "service-spec.snapshot.json"),
    `${JSON.stringify(serviceSpec, null, 2)}\n`
  );

  process.stdout.write(
    `${JSON.stringify(
      {
        command: "generate",
        outdir: outputDir,
        files: [
          "adapter.generated.ts",
          "types.generated.ts",
          "service-spec.snapshot.json",
        ],
      },
      null,
      2
    )}\n`
  );
}

async function handleValidate(flags: Record<string, string | boolean>): Promise<void> {
  const specPath = requireString(flags.spec, "--spec is required");
  const mappingSpec = await loadMappingSpec(specPath);
  const cwd = dirname(resolve(specPath));
  const serviceSpec = await loadServiceSpecFromMapping(mappingSpec, cwd);
  const result = validateMappingSpec(mappingSpec, serviceSpec);

  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.valid) {
    process.exitCode = 1;
  }
}

async function handleDrift(flags: Record<string, string | boolean>): Promise<void> {
  const specPath = requireString(flags.spec, "--spec is required");
  const baselinePath =
    readOptionalString(flags.baseline) ??
    resolve(dirname(resolve(specPath)), ".adapter-core", "service-spec.snapshot.json");
  const mappingSpec = await loadMappingSpec(specPath);
  const cwd = dirname(resolve(specPath));
  const current = await loadServiceSpecFromMapping(mappingSpec, cwd);
  const baseline = await loadSnapshot(baselinePath);
  const report = detectDrift(baseline, current);

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (report.breaking.length > 0) {
    process.exitCode = 1;
  }
}

async function handleInit(flags: Record<string, string | boolean>): Promise<void> {
  const service = requireString(flags.service, "--service is required");
  const openapi = readOptionalString(flags.openapi);
  const postman = readOptionalString(flags.postman);
  const output = readOptionalString(flags.out) ?? `${service}.mapping.yaml`;
  const spec: MappingSpec = {
    adapter: {
      name: service,
      version: "1.0.0",
      source: {
        ...(openapi ? { openapi } : {}),
        ...(postman ? { postman } : {}),
      },
    },
    webhooks: {
      example: {
        path: `/${service}/events/{{id}}.json`,
      },
    },
    resources: {},
    writebacks: {},
  };

  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(resolve(output), YAML.stringify(spec));
  process.stdout.write(
    `${JSON.stringify({ command: "init", output: resolve(output) }, null, 2)}\n`
  );
}

async function handleTriggers(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const repoRoot = readOptionalString(flags["repo-root"]);

  switch (subcommand) {
    case "generate": {
      const generation = await writeTriggerCatalog({ repoRoot });
      process.stdout.write(`${JSON.stringify(renderTriggerSummary("generate", generation), null, 2)}\n`);
      return;
    }
    case "check": {
      const generation = await writeTriggerCatalog({ check: true, repoRoot });
      process.stdout.write(`${JSON.stringify(renderTriggerSummary("check", generation), null, 2)}\n`);
      return;
    }
    case "help":
    case undefined:
      printTriggersHelp();
      return;
    default:
      throw new Error(`Unknown triggers command "${subcommand}"`);
  }
}

function renderTriggerSummary(
  command: "check" | "generate",
  generation: Awaited<ReturnType<typeof writeTriggerCatalog>>
): Record<string, unknown> {
  return {
    command: `triggers ${command}`,
    providers: Object.keys(generation.catalog).length,
    adaptersWithoutKnownTriggers: generation.adaptersWithoutKnownTriggers,
  };
}

function parseFlags(args: string[]): Record<string, string | boolean> {
  const output: Record<string, string | boolean> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("--")) {
      continue;
    }
    const key = arg.slice(2);
    const next = args[index + 1];
    if (!next || next.startsWith("--")) {
      output[key] = true;
      continue;
    }
    output[key] = next;
    index += 1;
  }

  return output;
}

async function loadSnapshot(location: string): Promise<ServiceSpec> {
  const text = await readFile(resolve(location), "utf8");
  return JSON.parse(text) as ServiceSpec;
}

function requireString(value: string | boolean | undefined, message: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(message);
  }
  return value;
}

function readOptionalString(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function renderValidation(
  issues: Array<{ level: string; path: string; message: string }>
): string {
  return issues
    .map((issue) => `${issue.level.toUpperCase()}: ${issue.path}: ${issue.message}`)
    .join("\n");
}

const MOVED_DOCS_COMMANDS: Record<string, string> = {
  "docs-to-spec": "generate",
  "docs-update": "update",
  "docs-check": "check",
};

function movedDocsCommand(command: string): string {
  return (
    `"adapter-core ${command}" moved to the @relayfile/docs-to-spec package. ` +
    `Run: npx @relayfile/docs-to-spec ${MOVED_DOCS_COMMANDS[command]}`
  );
}

function printHelp(): void {
  process.stdout.write(`adapter-core

Commands:
  generate --spec <mapping> --outdir <dir>
  validate --spec <mapping>
  drift --spec <mapping> [--baseline <snapshot>]
  init --service <name> (--openapi <url> | --postman <url>) [--out <file>]
  triggers generate [--repo-root <path>]
  triggers check [--repo-root <path>]
  scope-keys generate [--repo-root <path>]
  scope-keys check [--repo-root <path>]
  writeback-paths generate [--repo-root <path>]
  writeback-paths check [--repo-root <path>]
  mcp-events generate [--repo-root <path>]
  mcp-events check [--repo-root <path>]
  inbound generate [--repo-root <path>]
  inbound check [--repo-root <path>]

Docs crawling (docs-to-spec, docs-update, docs-check) moved to @relayfile/docs-to-spec.
`);
}

function printTriggersHelp(): void {
  process.stdout.write(`adapter-core triggers

Commands:
  triggers generate [--repo-root <path>]
  triggers check [--repo-root <path>]
`);
}

async function handleScopeKeys(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const repoRoot = readOptionalString(flags["repo-root"]);

  switch (subcommand) {
    case "generate": {
      const generation = await writeScopeKeyCatalog({ repoRoot });
      process.stdout.write(`${JSON.stringify(renderScopeKeySummary("generate", generation), null, 2)}\n`);
      return;
    }
    case "check": {
      const generation = await writeScopeKeyCatalog({ check: true, repoRoot });
      process.stdout.write(`${JSON.stringify(renderScopeKeySummary("check", generation), null, 2)}\n`);
      return;
    }
    case "help":
    case undefined:
      printScopeKeysHelp();
      return;
    default:
      throw new Error(`Unknown scope-keys command "${subcommand}"`);
  }
}

function renderScopeKeySummary(
  command: "check" | "generate",
  generation: Awaited<ReturnType<typeof writeScopeKeyCatalog>>
): Record<string, unknown> {
  return {
    command: `scope-keys ${command}`,
    providers: Object.keys(generation.catalog).length,
    adaptersWithoutKnownScopeKeys: generation.adaptersWithoutKnownScopeKeys,
  };
}

function printScopeKeysHelp(): void {
  process.stdout.write(`adapter-core scope-keys

Commands:
  scope-keys generate [--repo-root <path>]
  scope-keys check [--repo-root <path>]
`);
}

async function handleWritebackPaths(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const repoRoot = readOptionalString(flags["repo-root"]);

  switch (subcommand) {
    case "generate": {
      const generation = await writeWritebackPathCatalog({ repoRoot });
      process.stdout.write(`${JSON.stringify(renderWritebackPathSummary("generate", generation), null, 2)}\n`);
      return;
    }
    case "check": {
      const generation = await writeWritebackPathCatalog({ check: true, repoRoot });
      process.stdout.write(`${JSON.stringify(renderWritebackPathSummary("check", generation), null, 2)}\n`);
      return;
    }
    case "help":
    case undefined:
      printWritebackPathsHelp();
      return;
    default:
      throw new Error(`Unknown writeback-paths command "${subcommand}"`);
  }
}

function renderWritebackPathSummary(
  command: "check" | "generate",
  generation: Awaited<ReturnType<typeof writeWritebackPathCatalog>>
): Record<string, unknown> {
  return {
    command: `writeback-paths ${command}`,
    providers: Object.keys(generation.catalog).length,
    adaptersWithoutWritebackPaths: generation.adaptersWithoutWritebackPaths,
  };
}

function printWritebackPathsHelp(): void {
  process.stdout.write(`adapter-core writeback-paths

Commands:
  writeback-paths generate [--repo-root <path>]
  writeback-paths check [--repo-root <path>]
`);
}

async function handleInbound(args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const flags = parseFlags(rest);
  const repoRoot = readOptionalString(flags["repo-root"]);

  switch (subcommand) {
    case "generate": {
      const generation = await writeInboundCapabilityCatalog({ repoRoot });
      process.stdout.write(
        `${JSON.stringify(renderInboundSummary("generate", generation), null, 2)}\n`,
      );
      return;
    }
    case "check": {
      const generation = await writeInboundCapabilityCatalog({
        check: true,
        repoRoot,
      });
      process.stdout.write(
        `${JSON.stringify(renderInboundSummary("check", generation), null, 2)}\n`,
      );
      return;
    }
    case "help":
    case undefined:
      printInboundHelp();
      return;
    default:
      throw new Error(`Unknown inbound command "${subcommand}"`);
  }
}

function renderInboundSummary(
  command: "check" | "generate",
  generation: Awaited<ReturnType<typeof writeInboundCapabilityCatalog>>,
): Record<string, unknown> {
  return {
    command: `inbound ${command}`,
    capabilities: generation.catalog.length,
    catalogVersion: generation.catalogVersion,
    providers: generation.sources.map(({ providerId }) => providerId),
  };
}

function printInboundHelp(): void {
  process.stdout.write(`adapter-core inbound

Commands:
  inbound generate [--repo-root <path>]
  inbound check [--repo-root <path>]
`);
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});

async function handleMcpEvents(args: string[]): Promise<void> {
  const [command, ...rest] = args;
  if (!command || command === "help") {
    process.stdout.write("adapter-core mcp-events generate|check [--repo-root <path>]\n");
    return;
  }
  if (command !== "generate" && command !== "check") throw new Error(`Unknown mcp-events command "${command}"`);
  const flags = parseFlags(rest);
  const result = await writeMcpEventCatalog({ repoRoot: readOptionalString(flags["repo-root"]), check: command === "check" });
  process.stdout.write(`${JSON.stringify({ command, events: result.catalog.length, catalogVersion: result.catalogVersion })}\n`);
}
