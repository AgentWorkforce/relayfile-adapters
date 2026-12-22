import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { MCP_EVENT_CATALOG } from "@relayfile/adapter-core/mcp-events";
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const packages = [
  ...new Set(MCP_EVENT_CATALOG.map((entry) => entry.packageName)),
];
for (const packageName of packages) {
  test(`${packageName} executable declarations match discovery metadata and valid schemas`, async () => {
    const { mcpEvents } = await import(`${packageName}/mcp-events`);
    const expected = MCP_EVENT_CATALOG.filter(
      (entry) => entry.packageName === packageName,
    );
    assert.equal(mcpEvents.length, expected.length);
    const validator = new Ajv2020({ strict: false, validateFormats: false });
    for (const declaration of mcpEvents) {
      const metadata = expected.find(
        (entry) => entry.definition.name === declaration.definition.name,
      );
      assert.ok(metadata);
      assert.deepEqual(metadata.definition, declaration.definition);
      assert.equal(metadata.revision, declaration.revision);
      assert.equal(metadata.nextSteps, declaration.nextSteps);
      assert.deepEqual(metadata.sourceWebhookTypes, declaration.sourceWebhookTypes);
      assert.deepEqual(metadata.filters, declaration.filters);
      assert.deepEqual(metadata.upgradable, declaration.upgradable);
      validator.compile(declaration.definition.inputSchema);
      validator.compile(declaration.definition.payloadSchema);
    }
  });
  test(`${packageName} MCP events bundle for Workers without mount or Node dependencies`, async () => {
    const result = await build({
      absWorkingDir: repoRoot,
      stdin: {
        contents: `export * from "${packageName}/mcp-events";`,
        resolveDir: repoRoot,
      },
      platform: "browser",
      bundle: true,
      format: "esm",
      treeShaking: false,
      ignoreAnnotations: true,
      write: false,
      metafile: true,
    });
    assert.ok(
      Object.keys(result.metafile.inputs).every(
        (path) =>
          !path.includes("node_modules/ajv/") &&
          !path.endsWith("catalog-generator.js"),
      ),
    );
  });
}


test("aggregate registry bundles for Workers and exports executable entries", async () => {
  const { MCP_EVENT_REGISTRY, MCP_EVENT_CATALOG_VERSION } = await import("@relayfile/mcp-events");
  assert.equal(MCP_EVENT_REGISTRY.catalogVersion, MCP_EVENT_CATALOG_VERSION);
  assert.equal(MCP_EVENT_REGISTRY.list().length, MCP_EVENT_CATALOG.length);
  const envelope = MCP_EVENT_REGISTRY.envelope();
  assert.equal(envelope.catalogVersion, MCP_EVENT_CATALOG_VERSION);
  assert.deepEqual(JSON.parse(JSON.stringify(envelope)), envelope);
  const result = await build({
    absWorkingDir: repoRoot,
    stdin: { contents: 'export * from "@relayfile/mcp-events";', resolveDir: repoRoot },
    platform: "browser", bundle: true, format: "esm", treeShaking: false,
    ignoreAnnotations: true, write: false, metafile: true,
  });
  assert.ok(Object.keys(result.metafile.inputs).every(path => !path.includes("node_modules/ajv/") && !path.endsWith("catalog-generator.js") && !path.endsWith("webhook-normalizer.js")));
});


test("aggregate snapshot is independent of a changed installed core catalogue", async () => {
  const { MCP_EVENT_CATALOG_VERSION } = await import("@relayfile/mcp-events");
  let replaced = false;
  const result = await build({
    absWorkingDir: repoRoot,
    stdin: { contents: 'export * from "@relayfile/mcp-events";', resolveDir: repoRoot },
    platform: "browser", bundle: true, format: "esm", treeShaking: false,
    write: false,
    plugins: [{ name: "future-core-catalogue", setup(builder) {
      builder.onLoad({ filter: /core\/dist\/src\/mcp-events\/catalog\.generated\.js$/ }, () => {
        replaced = true;
        return { contents: 'export const MCP_EVENT_CATALOG = []; export const MCP_EVENT_CATALOG_VERSION = "future-core"; export const ADAPTERS_WITHOUT_MCP_EVENTS = [];', loader: "js" };
      });
    } }],
  });
  assert.ok(replaced);
  const bundled = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
  assert.equal(bundled.MCP_EVENT_REGISTRY.catalogVersion, MCP_EVENT_CATALOG_VERSION);
  assert.equal(bundled.MCP_EVENT_REGISTRY.list().length, MCP_EVENT_CATALOG.length);
});
