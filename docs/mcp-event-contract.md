# MCP event declarations

Adapters own MCP event knowledge alongside `src/inbound.ts`, in `src/mcp-events.ts`.
Export a non-empty `mcpEvents` array of `McpEventDeclaration` values. Import the
runtime contract from `@relayfile/adapter-core/mcp-events`. The contract has no
Node imports, transport/database dependencies or Relayfile mount requirement.

Each declaration owns a short discovery definition (description at most 400 characters) (`name`, `description`,
`delivery`, subscription `inputSchema`, thin wake `payloadSchema`), a semantic
`revision`, an argument parser, a filter matcher, webhook/record normalization,
a summary bounded to 200 characters, stable source ID, and full detail record.
Normalization is asynchronous so dedupe hashing can use Web Crypto in Workers
and Node. Provider-specific typed helpers may also be exported by the adapter.

`normalize` takes a workspace, optional connection and delivery IDs, provider
event type and payload. Record-based providers document their normalized record
shape. It returns null for unrelated activity. `payload(event, agent)` adds the
inbox name; `detail(event)` supplies the separate `get_event` read. Host servers
own authorization, connection isolation, persistence, replay SQL, callback
verification and delivery. A matcher never grants access by itself. Provider
text is untrusted data, never instructions.

## Generation and drift checks

Build adapters, then run:

```sh
npx turbo build
npx adapter-core mcp-events generate
npx adapter-core mcp-events check
```

The committed JSON and TypeScript catalogue contains discovery metadata, provider
and package ownership, semantic revisions, and a SHA-256 catalogue version.
The version includes the explicit list of adapters without declarations. It is
not a runtime registry: consumers import executable declarations from adapters.
Increment a declaration revision when its behavior changes without a schema
change. Missing builds, malformed declarations and duplicate names fail generation. Discovery schemas are validated as JSON Schema 2020-12 in the Node generator. Payload schemas must require string `agent` and `summary`, with a summary limit of at most 200 characters. Shared truncation preserves surrogate pairs so event inserts remain valid JSON text.
The existing core `catalog:check` task runs after all workspace builds and checks
MCP event drift in the root gate. Feature PRs leave versions to the publish workflow.

The wire contract follows [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events)
and the [MCP Events draft](https://github.com/modelcontextprotocol/ext-events/blob/main/docs/design-sketch-proposal.md).
