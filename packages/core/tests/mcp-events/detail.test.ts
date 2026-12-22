import assert from "node:assert/strict";
import test from "node:test";
import { boundedMcpEventDetail } from "../../src/mcp-events/detail.js";
import { EVENT_LIMITS, exceededMcpEventDetailLimit } from "../../src/mcp-events/limits.js";

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

test("whole-detail bounds preserve metadata at and above the exact byte boundary", () => {
  const metadata = { id: "i".repeat(300), url: `https://example.test/${"u".repeat(900)}`, selector: ["p", "q"] };
  const render = (text: string | null, truncated: boolean) => ({ ...metadata, text, truncated });
  const exact = "x".repeat(EVENT_LIMITS.detailBytes - bytes(render("", false)));
  assert.equal(bytes(render(exact, false)), EVENT_LIMITS.detailBytes);
  for (const text of [exact, `${exact}😀`]) {
    const detail = boundedMcpEventDetail(text, render);
    assert.equal(exceededMcpEventDetailLimit(detail), null);
    assert.deepEqual({ id: detail.id, url: detail.url, selector: detail.selector }, metadata);
    assert.equal(detail.truncated, text !== exact);
    assert.ok(text.startsWith(String(detail.text)));
    assert.doesNotMatch(String(detail.text), /[\uD800-\uDFFF]/u);
    assert.equal(detail.text, exact);
  }
});

test("escaped Unicode text uses the entire JSON budget and cuts only complete code points", () => {
  const text = '"\\\n😀'.repeat(30000);
  const render = (content: string | null, truncated: boolean) => ({ id: "i", record: { content, truncated } });
  const detail = boundedMcpEventDetail(text, render);
  const prefix = String(detail.record.content);
  assert.equal(exceededMcpEventDetailLimit(detail), null);
  assert.ok(text.startsWith(prefix));
  assert.doesNotMatch(prefix, /[\uD800-\uDFFF]/u);
  const count = Array.from(prefix).length;
  assert.match(exceededMcpEventDetailLimit(render(Array.from(text).slice(0, count + 1).join(""), true))!, /65536/);
});

test("a renderer may omit raw objects while retaining every metadata value", () => {
  const metadata = { id: "i".repeat(300), url: "https://example.test/" + "u".repeat(900), issueId: "i", projectId: "p" };
  const entity = { description: "x".repeat(70000) };
  const detail = boundedMcpEventDetail("short", (text, truncated) => ({
    ...metadata, text, ...(truncated ? { truncated: true } : { entity }),
  }));
  assert.deepEqual(detail, { ...metadata, text: "short", truncated: true });
  assert.equal(entity.description.length, 70000);
});

test("metadata exceeding the budget is refused rather than shortened or omitted", () => {
  const id = "i".repeat(70000);
  assert.throws(() => boundedMcpEventDetail(null, (text, truncated) => ({ id, text, truncated })), /metadata exceeds.*65536/);
  assert.equal(id.length, 70000);
});

test("large inputs keep every selected-prefix probe within the output budget", () => {
  const text = "x".repeat(5 * 1024 * 1024) + "😀";
  let largestSelectedProbe = 0;
  const detail = boundedMcpEventDetail(text, (prefix, truncated) => {
    if (truncated) largestSelectedProbe = Math.max(largestSelectedProbe, prefix?.length ?? 0);
    return { id: "i", text: prefix, truncated };
  });
  assert.ok(largestSelectedProbe <= EVENT_LIMITS.detailBytes);
  assert.equal(exceededMcpEventDetailLimit(detail), null);
  assert.ok(text.startsWith(String(detail.text)));
  assert.doesNotMatch(String(detail.text), /[\uD800-\uDFFF]/u);
});
