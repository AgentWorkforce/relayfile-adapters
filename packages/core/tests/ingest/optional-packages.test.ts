import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadPostmanSpec } from "@relayfile/adapter-core/ingest";
import { describeMissingPackage } from "../../src/optional-package.js";

test("loadPostmanSpec converts a collection with the optional converter installed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "core-postman-"));
  try {
    await writeFile(
      join(dir, "collection.json"),
      JSON.stringify({
        info: {
          name: "Widgets",
          schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
        },
        item: [
          {
            name: "List widgets",
            request: { method: "GET", url: { raw: "https://api.example.com/widgets", path: ["widgets"] } },
          },
        ],
      }),
    );
    const spec = await loadPostmanSpec("collection.json", dir);
    assert.match(JSON.stringify(spec), /\/widgets/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("describeMissingPackage names the package to install", () => {
  for (const [code, message] of [
    ["ERR_MODULE_NOT_FOUND", "Cannot find package 'ajv' imported from /app/x.js"],
    ["MODULE_NOT_FOUND", "Cannot find module 'ajv/dist/2020.js'\nRequire stack:\n- /app/x.js"],
  ] as const) {
    const cause = Object.assign(new Error(message), { code });
    const error = describeMissingPackage(cause, "ajv", "ajv@^8.20.0", "Validating") as Error;
    assert.match(error.message, /npm install ajv@\^8\.20\.0/);
    assert.equal(error.cause, cause);
  }
});

test("describeMissingPackage recognizes Yarn Plug'n'Play errors", () => {
  const pnpError = (request: string) =>
    Object.assign(new Error(`@relayfile/adapter-core tried to access ${request}, but it isn't declared in its dependencies`), {
      code: "MODULE_NOT_FOUND",
      data: { request },
    });
  const missing = describeMissingPackage(pnpError("ajv/dist/2020.js"), "ajv", "ajv@^8.20.0", "Validating") as Error;
  assert.match(missing.message, /npm install ajv@\^8\.20\.0/);
  const transitive = pnpError("fast-uri");
  assert.equal(describeMissingPackage(transitive, "ajv", "ajv", "Validating"), transitive);
});

test("describeMissingPackage passes other failures through", () => {
  const transitive = Object.assign(
    new Error("Cannot find module 'fast-uri'\nRequire stack:\n- /app/node_modules/'ajv'/dist/core.js"),
    { code: "MODULE_NOT_FOUND" },
  );
  const other = new Error("Cannot find package 'ajv'");
  for (const error of [transitive, other]) {
    assert.equal(describeMissingPackage(error, "ajv", "ajv", "Validating"), error);
  }
});
