import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { tmpdir } from "node:os";
import {
  defineMcpEvent,
  eventHash,
  canonicalEventJson,
  shortSummary,
  shortSummaryWithTruncation,
  truncateEventText,
} from "../../src/mcp-events/types.js";
import {
  generateMcpEventCatalog,
  writeMcpEventCatalog,
  validateMcpEventDeclaration,
} from "../../src/mcp-events/catalog-generator.js";

test("runtime helpers preserve canonical cloud SHA-256 source identity and bounded summaries", async () => {
  assert.equal(
    await eventHash("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(canonicalEventJson({ b: [2, 1], a: 1 }), '{"a":1,"b":[2,1]}');
  assert.equal(shortSummary("x".repeat(300)).length, 200);
  assert.equal(shortSummary("a\n b"), "a b");
  const boundary = "x".repeat(198) + "😀" + "tail";
  assert.equal(shortSummary(boundary), "x".repeat(198) + "…");
  assert.equal(
    new TextDecoder().decode(new TextEncoder().encode(shortSummary(boundary))),
    shortSummary(boundary),
  );
  const body = truncateEventText("x".repeat(15998) + "😀tail", 16000);
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(body)), body);
});
test("summary builders report only limit cuts and preserve surrogate pairs", () => {
  for (const value of ["x".repeat(200), "x".repeat(198) + "😀"]) {
    assert.deepEqual(shortSummaryWithTruncation(value), { summary: value, truncated: false });
    const result = shortSummaryWithTruncation(value + "x");
    assert.equal(result.truncated, true);
    assert.equal(result.summary, shortSummary(value + "x"));
    assert.equal(new TextDecoder().decode(new TextEncoder().encode(result.summary)), result.summary);
  }
  assert.deepEqual(shortSummaryWithTruncation("x" + " ".repeat(201)), { summary: "x", truncated: false });
});
const schema = { type: "object", properties: {} };
const payloadSchema = {
  type: "object",
  properties: {
    agent: { type: "string" },
    summary: { type: "string", maxLength: 200 },
  },
  required: ["agent", "summary"],
};
const declaration = defineMcpEvent({
  providerId: "sample",
  revision: 1,
  nextSteps: "Read the detail.",
  sourceWebhookTypes: ["updated"],
  filters: [],
  upgradable: [],
  definition: {
    name: "sample.updated",
    description: "An update.",
    delivery: ["webhook"],
    inputSchema: schema,
    payloadSchema,
  },
  parseArguments: (raw) => raw,
  normalize: async () => null,
  matches: () => true,
});
test("declarations supply thin inbox payload and separate detail", () => {
  validateMcpEventDeclaration(declaration);
  const event = {
    sourceId: "source",
    occurredAt: null,
    match: {},
    data: { summary: "hello" },
    detail: { text: "full" },
  };
  assert.deepEqual(declaration.payload(event, "inbox"), {
    summary: "hello",
    agent: "inbox",
  });
  assert.deepEqual(declaration.detail(event), { text: "full" });
  assert.equal(declaration.sourceId(event), "source");
  for (const patch of [{ nextSteps: "" }, { sourceWebhookTypes: [] }, { sourceWebhookTypes: ["updated", "updated"] }])
    assert.throws(() => validateMcpEventDeclaration({ ...declaration, ...patch }));
  assert.throws(() =>
    validateMcpEventDeclaration({ ...declaration, revision: 0 }),
  );
  assert.throws(() =>
    validateMcpEventDeclaration({
      ...declaration,
      definition: { ...declaration.definition, description: "x".repeat(401) },
    }),
  );
  assert.throws(() =>
    validateMcpEventDeclaration({
      ...declaration,
      definition: { ...declaration.definition, payloadSchema: schema },
    }),
  );
  for (const patch of [
    { filters: [{ argument: "missing", fields: ["summary"] }] },
    { filters: [{ argument: "missing", fields: [] }] },
    { upgradable: ["summary"] },
  ]) assert.throws(() => validateMcpEventDeclaration({ ...declaration, ...patch }));
  for (const invalid of [
    { type: "object", properties: [] },
    { type: "object", properties: { id: "string" } },
    { type: "object", properties: {}, required: "id" },
  ]) {
    assert.throws(() =>
      validateMcpEventDeclaration({
        ...declaration,
        definition: { ...declaration.definition, inputSchema: invalid },
      }),
    );
  }
  assert.throws(() =>
    validateMcpEventDeclaration({
      ...declaration,
      definition: { ...declaration.definition, name: "other.update" },
    }),
  );
});
test("package-owned declarations generate local imports without an aggregate self-dependency", async () => {
  const root = await mkdtemp(join(tmpdir(), "mcp-local-catalog-"));
  try {
    for (const directory of ["packages/core", "packages/mcp-events/src", "packages/mcp-events/dist"]) await mkdir(join(root, directory), { recursive: true });
    await writeFile(join(root, "packages/core/package.json"), JSON.stringify({ name: "@relayfile/adapter-core", version: "1.0.0" }));
    await writeFile(join(root, "packages/mcp-events/package.json"), JSON.stringify({ name: "@relayfile/mcp-events", version: "0.1.0", type: "module" }));
    await writeFile(join(root, "packages/mcp-events/src/mcp-events.ts"), "local declarations");
    await assert.rejects(generateMcpEventCatalog(root), /Build @relayfile\/mcp-events/);
    const descriptor = JSON.stringify({ providerId: declaration.providerId, revision: declaration.revision, nextSteps: declaration.nextSteps, sourceWebhookTypes: declaration.sourceWebhookTypes, filters: declaration.filters, definition: declaration.definition });
    await writeFile(join(root, "packages/mcp-events/dist/mcp-events.js"), `const declaration = ${descriptor}; for (const key of ["parseArguments","normalize","matches","summarize","sourceId","detail","payload"]) declaration[key] = () => null; export const mcpEvents = [declaration];`);
    const generated = await writeMcpEventCatalog({ repoRoot: root });
    assert.equal(generated.catalog.length, 1);
    assert.equal(generated.catalog[0]!.packageName, "@relayfile/mcp-events");
    assert.deepEqual(generated.adaptersWithoutMcpEvents, []);
    const registry = await readFile(join(root, "packages/mcp-events/src/registry.generated.ts"), "utf8");
    assert.ok(registry.includes('from "./mcp-events.js"'));
    assert.ok(!registry.includes('from "@relayfile/mcp-events/mcp-events"'));
    const manifest = JSON.parse(await readFile(join(root, "packages/mcp-events/package.json"), "utf8"));
    assert.deepEqual(manifest.dependencies, { "@relayfile/adapter-core": "1.0.0" });
    await writeMcpEventCatalog({ repoRoot: root, check: true });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("generator detects drift, missing builds, invalid exports and duplicate names", async () => {
  const tempRoot = tmpdir();
  const root = await mkdtemp(join(tempRoot, "mcp-catalog-"));
  try {
    await mkdir(join(root, "packages/sample/src"), { recursive: true });
    await mkdir(join(root, "packages/mcp-events/src"), { recursive: true });
    await mkdir(join(root, "packages/core"), { recursive: true });
    await writeFile(join(root, "packages/mcp-events/package.json"), JSON.stringify({ name: "@relayfile/mcp-events", version: "0.1.0", type: "module" }));
    await writeFile(join(root, "packages/core/package.json"), JSON.stringify({ name: "@relayfile/adapter-core", version: "1.0.0", type: "module" }));
    await writeFile(
      join(root, "packages/sample/package.json"),
      JSON.stringify({ name: "@relayfile/adapter-sample", version: "1.0.0", type: "module" }),
    );
    let generation = await generateMcpEventCatalog(root);
    assert.deepEqual(generation.adaptersWithoutMcpEvents, [
      "@relayfile/adapter-sample",
    ]);
    await writeMcpEventCatalog({ repoRoot: root });
    await writeMcpEventCatalog({ repoRoot: root, check: true });
    await writeFile(
      join(root, "packages/core/src/mcp-events/catalog.generated.ts"),
      "stale",
    );
    await assert.rejects(
      writeMcpEventCatalog({ repoRoot: root, check: true }),
      /out of sync/,
    );
    await writeFile(
      join(root, "packages/sample/src/mcp-events.ts"),
      "declaration",
    );
    await assert.rejects(generateMcpEventCatalog(root), /Build/);
    await mkdir(join(root, "packages/sample/dist"));
    const descriptor = JSON.stringify({
      providerId: "sample",
      revision: 1,
      nextSteps: declaration.nextSteps,
      sourceWebhookTypes: declaration.sourceWebhookTypes,
      filters: declaration.filters,
      upgradable: declaration.upgradable,
      definition: declaration.definition,
    });
    const source = `const declaration = ${descriptor}; for (const key of ["parseArguments","normalize","matches","summarize","sourceId","detail","payload"]) declaration[key] = () => null; export const mcpEvents = [declaration];`;
    await writeFile(join(root, "packages/sample/dist/mcp-events.js"), source);
    generation = await generateMcpEventCatalog(root);
    assert.deepEqual(generation.catalog, [
      {
        providerId: "sample",
        revision: 1,
        nextSteps: declaration.nextSteps,
        sourceWebhookTypes: declaration.sourceWebhookTypes,
        filters: declaration.filters,
        upgradable: declaration.upgradable,
        packageName: "@relayfile/adapter-sample",
        definition: declaration.definition,
      },
    ]);
    const version = generation.catalogVersion;
    await writeMcpEventCatalog({ repoRoot: root });
    await writeMcpEventCatalog({ repoRoot: root, check: true });
    const json = JSON.parse(
      await readFile(
        join(root, "packages/core/src/mcp-events/catalog.generated.json"),
        "utf8",
      ),
    );
    assert.deepEqual(json.catalog, generation.catalog);
    assert.equal(json.catalogVersion, version);
    const ts = await readFile(
      join(root, "packages/core/src/mcp-events/catalog.generated.ts"),
      "utf8",
    );
    assert.ok(ts.includes('"sample.updated"'));
    assert.ok(ts.includes(version));
    const registry = join(root, "packages/mcp-events/src/registry.generated.ts");
    assert.ok((await readFile(registry, "utf8")).includes('"@relayfile/adapter-sample/mcp-events"'));
    const snapshot = join(root, "packages/mcp-events/src/catalog.generated.ts");
    assert.ok((await readFile(snapshot, "utf8")).includes(version));
    await writeFile(snapshot, "stale");
    await assert.rejects(writeMcpEventCatalog({ repoRoot: root, check: true }), /out of sync/);
    await writeMcpEventCatalog({ repoRoot: root });
    const manifest = JSON.parse(await readFile(join(root, "packages/mcp-events/package.json"), "utf8"));
    assert.deepEqual(manifest.dependencies, { "@relayfile/adapter-core": "1.0.0", "@relayfile/adapter-sample": "1.0.0" });
    await writeFile(registry, "stale");
    await assert.rejects(writeMcpEventCatalog({ repoRoot: root, check: true }), /out of sync/);
    await writeMcpEventCatalog({ repoRoot: root });
    await writeFile(join(root, "packages/mcp-events/package.json"), JSON.stringify({ ...manifest, dependencies: {} }));
    await assert.rejects(writeMcpEventCatalog({ repoRoot: root, check: true }), /out of sync/);
    await writeMcpEventCatalog({ repoRoot: root });
    await writeMcpEventCatalog({ repoRoot: root, check: true });
    await mkdir(join(root, "packages/duplicate/src"), { recursive: true });
    await mkdir(join(root, "packages/duplicate/dist"));
    await writeFile(
      join(root, "packages/duplicate/package.json"),
      JSON.stringify({ name: "@relayfile/adapter-duplicate", type: "module" }),
    );
    await writeFile(
      join(root, "packages/duplicate/src/mcp-events.ts"),
      "declaration",
    );
    await writeFile(
      join(root, "packages/duplicate/dist/mcp-events.js"),
      source,
    );
    await assert.rejects(generateMcpEventCatalog(root), /Duplicate MCP event/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
