import assert from "node:assert/strict";
import test from "node:test";
import type { MappingSpec } from "@relayfile/adapter-core";
import { loadServiceSpecFromMapping } from "@relayfile/adapter-core/ingest";
import { loadDocsServiceSpec } from "../src/index.js";

test("adapter-core resolves a source.docs mapping through this package", async (t) => {
  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    requested.push(url);
    if (url === "https://docs.example.com/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n");
    }
    if (url === "https://docs.example.com/api") {
      return new Response("<main><h1>Widgets API</h1><p>GET /widgets/{id}</p></main>");
    }
    if (url === "https://llm.example.test/extract") {
      return new Response(
        JSON.stringify({
          output: {
            text: JSON.stringify({
              title: "Widgets API",
              endpoints: [
                {
                  method: "GET",
                  path: "/widgets/{id}",
                  parameters: [{ name: "id", in: "path", type: "string", required: true }],
                  responseShape: { id: "string" },
                },
              ],
              webhooks: [],
            }),
          },
        })
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const mapping: MappingSpec = {
    adapter: {
      name: "widgets",
      version: "1.0.0",
      source: {
        docs: { url: "https://docs.example.com/api", rateLimitMs: 0 },
        llm: { provider: "custom", endpoint: "https://llm.example.test/extract" },
      },
    },
    webhooks: {},
    resources: {},
    writebacks: {},
  };

  const service = await loadServiceSpecFromMapping(mapping);

  assert.equal(service.sourceKind, "docs");
  assert.equal(service.sourceLocation, "https://docs.example.com/api");
  assert.ok(requested.includes("https://llm.example.test/extract"));
  assert.match(JSON.stringify(service), /\/widgets\/\{id\}/);
});

test("adapter-core uses an explicitly passed docs loader", async () => {
  const mapping: MappingSpec = {
    adapter: {
      name: "widgets",
      version: "1.0.0",
      source: { docs: { url: "https://docs.example.com/api" } },
    },
    webhooks: {},
    resources: {},
    writebacks: {},
  };
  const expected = { sourceKind: "docs" } as Awaited<ReturnType<typeof loadDocsServiceSpec>>;
  const seen: MappingSpec[] = [];

  const service = await loadServiceSpecFromMapping(mapping, process.cwd(), {
    loadDocsServiceSpec: async (spec) => {
      seen.push(spec);
      return expected;
    },
  });

  assert.equal(service, expected);
  assert.deepEqual(seen, [mapping]);
});
