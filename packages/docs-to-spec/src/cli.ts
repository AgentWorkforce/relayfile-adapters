#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";
import {
  ChangeDetector,
  defaultSyncConfig,
  DocsCrawler,
  APIExtractor,
  SpecGenerator,
  MappingGenerator,
  SpecUpdater,
  type DocsLlmConfig,
  type DocsSourceConfig,
  type DocsSpecMetadata,
  type DocsSyncConfig,
} from "./index.js";

async function main(argv: string[]): Promise<void> {
  const [command, ...args] = argv;
  const flags = parseFlags(args);

  // The docs-* spellings are the names these commands had in adapter-core.
  switch (command) {
    case "generate":
    case "docs-to-spec":
      await handleDocsToSpec(flags);
      return;
    case "update":
    case "docs-update":
      await handleDocsUpdate(flags);
      return;
    case "check":
    case "docs-check":
      await handleDocsCheck(flags);
      return;
    case "help":
    case undefined:
      printHelp();
      return;
    default:
      throw new Error(`Unknown command "${command}"`);
  }
}

function printHelp(): void {
  process.stdout.write(`docs-to-spec

Commands:
  generate --url <docs-url> --out <dir> [--service <name>] [--paths <a,b>]
  update --spec <openapi.yaml> [--mapping <mapping.yaml>] [--force]
  check --spec <openapi.yaml>
`);
}

async function handleDocsToSpec(
  flags: Record<string, string | boolean>
): Promise<void> {
  const url = requireString(flags.url, "--url is required");
  const out = requireString(flags.out, "--out is required");
  const docsSource = parseDocsSourceFlags(flags, url);
  const sync = parseSyncFlags(flags);
  const llm = parseLlmFlags(flags);
  const serviceName = readOptionalString(flags.service) ?? inferServiceName(url);
  const outputDir = resolve(out);

  const pages = await new DocsCrawler(docsSource).crawl();
  const extracted = await new APIExtractor(llm).extract(pages);
  const spec = new SpecGenerator().generate(extracted, {
    apiName: serviceName,
    docsSource,
    sync,
    llm,
  });
  const mapping = new MappingGenerator().generate(extracted, {
    serviceName,
    docsSource,
    sync,
    llm,
  });

  await mkdir(outputDir, { recursive: true });
  const specPath = resolve(outputDir, `${serviceName}.openapi.yaml`);
  const mappingPath = resolve(outputDir, `${serviceName}.mapping.yaml`);
  await writeFile(specPath, spec);
  await writeFile(mappingPath, mapping);

  process.stdout.write(
    `${JSON.stringify(
      {
        command: "docs-to-spec",
        service: serviceName,
        spec: specPath,
        mapping: mappingPath,
        pages: pages.length,
        endpoints: extracted.endpoints.length,
        webhooks: extracted.webhooks.length,
      },
      null,
      2
    )}\n`
  );
}

async function handleDocsUpdate(
  flags: Record<string, string | boolean>
): Promise<void> {
  const specPath = requireString(flags.spec, "--spec is required");
  const specLocation = resolve(specPath);
  const existingSpec = await readFile(specLocation, "utf8");
  const document = asRecord(YAML.parse(existingSpec), "OpenAPI document");
  const metadata = readDocsMetadata(document);
  const detector = new ChangeDetector();
  const syncConfig = defaultSyncConfig(metadata.url, metadata.sync);
  const detectorResult =
    flags.force === true ? undefined : await detector.check(syncConfig);

  if (detectorResult && !detectorResult.changed) {
    process.stdout.write(
      `${JSON.stringify(
        {
          command: "docs-update",
          changed: false,
          reason: detectorResult.reason,
          spec: specLocation,
        },
        null,
        2
      )}\n`
    );
    return;
  }

  const pages = await new DocsCrawler({
    url: metadata.url,
    crawlPaths: metadata.crawlPaths,
    selectors: metadata.selectors,
  }).crawl();
  const extracted = await new APIExtractor(metadata.llm).extract(pages);
  const info = asLooseRecord(document.info);
  const updater = new SpecUpdater();
  const result = updater.update({
    existingSpec,
    extracted,
    apiName:
      typeof info?.title === "string"
        ? info.title
        : inferServiceName(metadata.url),
    apiVersion:
      typeof info?.version === "string" ? info.version : "1.0.0",
    docsSource: {
      url: metadata.url,
      crawlPaths: metadata.crawlPaths,
      selectors: metadata.selectors,
    },
    sync: metadata.sync,
    llm: metadata.llm,
    serviceNameForMapping:
      readOptionalString(flags.service) ?? inferServiceName(metadata.url),
  });

  await writeFile(specLocation, result.spec);
  const mappingLocation =
    readOptionalString(flags.mapping) ?? inferMappingPath(specLocation);
  if (result.mapping) {
    await writeFile(resolve(mappingLocation), result.mapping);
  }

  if (detectorResult) {
    await detector.record(syncConfig, detectorResult);
  }

  process.stdout.write(
    `${JSON.stringify(
      {
        command: "docs-update",
        changed: result.changed,
        spec: specLocation,
        mapping: resolve(mappingLocation),
        warnings: result.warnings,
        changes: result.changes,
      },
      null,
      2
    )}\n`
  );
}

async function handleDocsCheck(
  flags: Record<string, string | boolean>
): Promise<void> {
  const specPath = requireString(flags.spec, "--spec is required");
  const existingSpec = await readFile(resolve(specPath), "utf8");
  const document = asRecord(YAML.parse(existingSpec), "OpenAPI document");
  const metadata = readDocsMetadata(document);
  const detector = new ChangeDetector();
  const config = defaultSyncConfig(metadata.url, metadata.sync);
  const result = await detector.check(config);
  await detector.record(config, result);
  process.stdout.write(
    `${JSON.stringify({ command: "docs-check", ...result }, null, 2)}\n`
  );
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

function requireString(value: string | boolean | undefined, message: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(message);
  }
  return value;
}

function readOptionalString(value: string | boolean | undefined): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function parseDocsSourceFlags(
  flags: Record<string, string | boolean>,
  url: string
): DocsSourceConfig {
  return {
    url,
    crawlPaths: parseCsv(flags.paths),
    selectors: {
      content: readOptionalString(flags["content-selector"]),
      codeBlock: readOptionalString(flags["code-selector"]),
    },
  };
}

function parseSyncFlags(
  flags: Record<string, string | boolean>
): DocsSyncConfig | undefined {
  const trigger = readOptionalString(flags["sync-trigger"]);
  if (!trigger) {
    return undefined;
  }
  if (
    trigger !== "content-hash" &&
    trigger !== "changelog-rss" &&
    trigger !== "github-release"
  ) {
    throw new Error("--sync-trigger must be content-hash, changelog-rss, or github-release");
  }
  return {
    trigger,
    feedUrl: readOptionalString(flags["feed-url"]),
    repo: readOptionalString(flags.repo),
    stateFile: readOptionalString(flags["state-file"]),
  };
}

function parseLlmFlags(
  flags: Record<string, string | boolean>
): DocsLlmConfig | undefined {
  const hasLlmFlag = [
    flags["llm-provider"],
    flags["llm-endpoint"],
    flags["llm-model"],
    flags["llm-max-tokens"],
    flags["llm-concurrency"],
    flags["llm-chunk-size"],
  ].some((value) => value !== undefined);

  if (!hasLlmFlag) {
    return undefined;
  }

  const provider = readOptionalString(flags["llm-provider"]);
  return {
    provider:
      provider === "anthropic" || provider === "custom" || provider === "openai"
        ? provider
        : undefined,
    endpoint: readOptionalString(flags["llm-endpoint"]),
    model: readOptionalString(flags["llm-model"]),
    maxTokens: readOptionalNumber(flags["llm-max-tokens"]),
    concurrency: readOptionalNumber(flags["llm-concurrency"]),
    chunkSize: readOptionalNumber(flags["llm-chunk-size"]),
  };
}

function parseCsv(value: string | boolean | undefined): string[] | undefined {
  if (typeof value !== "string" || value.trim().length === 0) {
    return undefined;
  }
  const items = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function readOptionalNumber(value: string | boolean | undefined): number | undefined {
  if (typeof value !== "string" || value.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function inferServiceName(url: string): string {
  const parsed = new URL(url);
  const parts = [parsed.hostname.replace(/^www\./, ""), parsed.pathname]
    .join(" ")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  return parts[0]?.toLowerCase() ?? "docs-api";
}

function inferMappingPath(specPath: string): string {
  if (/\.openapi\.ya?ml$/i.test(specPath)) {
    return specPath.replace(/\.openapi\.ya?ml$/i, ".mapping.yaml");
  }
  if (/\.ya?ml$/i.test(specPath)) {
    return specPath.replace(/\.ya?ml$/i, ".mapping.yaml");
  }
  return `${specPath}.mapping.yaml`;
}

function readDocsMetadata(document: Record<string, unknown>): DocsSpecMetadata {
  const metadata = asRecord(document["x-docs-source"], "x-docs-source");
  const sync = asLooseRecord(metadata.sync);
  const llm = asLooseRecord(metadata.llm);
  const selectors = asLooseRecord(metadata.selectors);

  return {
    url: requireField(metadata.url, "x-docs-source.url"),
    crawlPaths: Array.isArray(metadata.crawlPaths)
      ? metadata.crawlPaths.filter((item): item is string => typeof item === "string")
      : undefined,
    selectors: selectors
      ? {
          content: typeof selectors.content === "string" ? selectors.content : undefined,
          codeBlock:
            typeof selectors.codeBlock === "string" ? selectors.codeBlock : undefined,
          pagination:
            typeof selectors.pagination === "string" ? selectors.pagination : undefined,
        }
      : undefined,
    sync: sync
      ? {
          trigger: requireField(sync.trigger, "x-docs-source.sync.trigger") as DocsSyncConfig["trigger"],
          feedUrl: typeof sync.feedUrl === "string" ? sync.feedUrl : undefined,
          repo: typeof sync.repo === "string" ? sync.repo : undefined,
        }
      : undefined,
    llm: llm
      ? {
          provider:
            llm.provider === "anthropic" ||
            llm.provider === "custom" ||
            llm.provider === "openai"
              ? (llm.provider as DocsLlmConfig["provider"])
              : undefined,
          endpoint: typeof llm.endpoint === "string" ? llm.endpoint : undefined,
          model: typeof llm.model === "string" ? llm.model : undefined,
          maxTokens: typeof llm.maxTokens === "number" ? llm.maxTokens : undefined,
          concurrency: typeof llm.concurrency === "number" ? llm.concurrency : undefined,
          chunkSize: typeof llm.chunkSize === "number" ? llm.chunkSize : undefined,
        }
      : undefined,
  };
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asLooseRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function requireField(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${label} is required`);
  }
  return value;
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
