# @relayfile/docs-to-spec

Bootstrap a relayfile adapter for an API that publishes documentation pages but
no OpenAPI or Postman file. It crawls the docs, extracts the API structure with
an LLM, and writes an OpenAPI spec plus a mapping file for
[`@relayfile/adapter-core`](../core/README.md).

This is an authoring tool: run it on a workstation or in CI, review what it
writes, and commit the result. Nothing at adapter runtime depends on it, which is
why it is a separate package from `adapter-core`.

## Install

```bash
npm install --save-dev @relayfile/docs-to-spec
```

## CLI

```bash
npx @relayfile/docs-to-spec generate \
  --url https://docs.example.com/api-reference \
  --out ./specs \
  --service example \
  --paths /api-reference/endpoints,/api-reference/webhooks \
  --sync-trigger content-hash
npx @relayfile/docs-to-spec check --spec specs/example.openapi.yaml
npx @relayfile/docs-to-spec update --spec specs/example.openapi.yaml
```

Generated OpenAPI files store crawl metadata in `x-docs-source`. That enables:

- `check` to do a cheap hash, RSS, or GitHub-release check before any crawl or LLM call
- `update` to re-crawl, diff against the current spec, preserve `x-human-edited: true` sections, and mark removed operations as deprecated

These commands were `adapter-core docs-to-spec`, `docs-update` and `docs-check`
before the split; those names still work as aliases here.

## Docs-backed mappings

Generated mapping files use `adapter.source.docs`. `adapter-core generate`,
`adapter-core validate` and `loadServiceSpecFromMapping` load this package on
demand to resolve such a mapping, so keep it installed next to `adapter-core`
for as long as a mapping has a docs source.

## API

```ts
import {
  DocsCrawler,
  APIExtractor,
  SpecGenerator,
  MappingGenerator,
  ChangeDetector,
  SpecUpdater,
  defaultSyncConfig,
  loadDocsServiceSpec,
} from "@relayfile/docs-to-spec";
```

`DocsCrawler` honours `robots.txt`, stays on the seed origin and paths, and rate
limits requests (one per second, 25 pages by default). See [DESIGN.md](DESIGN.md)
for the pipeline.
