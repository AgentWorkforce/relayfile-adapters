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
