import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ZENDESK_LAYOUT_PROMPT, zendeskLayoutPromptFile } from '../layout-prompt.js';

describe('zendesk layout prompt', () => {
  it('emits the integration layout guide at the zendesk root', () => {
    const file = zendeskLayoutPromptFile();

    assert.equal(file.path, '/zendesk/LAYOUT.md');
    assert.equal(file.contentType, 'text/markdown; charset=utf-8');
    assert.ok(file.content.endsWith('\n'));
  });

  it('ships rich content well above the generic-fallback threshold', () => {
    const bytes = Buffer.byteLength(ZENDESK_LAYOUT_PROMPT, 'utf8');
    assert.ok(bytes > 1000, `expected > 1000 bytes, got ${bytes}`);
  });

  it('describes the substrings consumers grep for', () => {
    const { content } = zendeskLayoutPromptFile();
    assert.match(content, /\bls\b/u);
    assert.match(content, /_index\.json/u);
    assert.match(content, /\bjq\b/u);
    // No by-* subtrees ship today; the guide must say so rather than invent one.
    assert.match(content, /no `by-\*` subtrees/u);
    for (const path of ['/zendesk/tickets/', '/zendesk/users/', '/zendesk/organizations/', '/comments/']) {
      assert.ok(content.includes(path), `expected ${path}`);
    }
  });

  it('keeps examples copy-pasteable and envelope-aware', () => {
    const { content } = zendeskLayoutPromptFile();
    // Every inline JSON example must parse.
    for (const [, json] of content.matchAll(/`(\{ ".*?\})`/gu)) {
      assert.doesNotThrow(() => JSON.parse(json!), `invalid JSON example: ${json}`);
    }
    // Shell examples must not contain <placeholder> redirections.
    const shell = content.slice(content.indexOf('```bash'));
    assert.doesNotMatch(shell, /<[A-Za-z]+>/u);
    assert.match(shell, /\(\.payload \/\/ \.\)/u);
  });
});
