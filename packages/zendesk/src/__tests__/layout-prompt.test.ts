import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ZENDESK_LAYOUT_PROMPT, zendeskLayoutPromptFile } from '../layout-prompt.js';
import { resources } from '../resources.js';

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
    assert.match(content, /`unknown` when a record has no status/u);
    for (const subtree of ['by-id', 'by-state', 'by-assignee', 'by-creator', 'by-priority']) {
      assert.ok(content.includes(`/zendesk/tickets/${subtree}/`), `expected ${subtree}`);
    }
    for (const index of ['/zendesk/_index.json', '/zendesk/tickets/_index.json', '/zendesk/users/_index.json', '/zendesk/organizations/_index.json']) {
      assert.ok(content.includes(index), `expected ${index}`);
    }
    for (const path of ['/zendesk/tickets/', '/zendesk/users/', '/zendesk/organizations/', '/comments/']) {
      assert.ok(content.includes(path), `expected ${path}`);
    }
  });

  it('documents aliases as ticket-only', () => {
    const { content } = zendeskLayoutPromptFile();
    assert.match(content, /Only tickets have aliases\./u);
    assert.match(content, /users and organizations have no aliases/u);
    assert.doesNotMatch(content, /\/zendesk\/(users|organizations)\/by-/u);
  });

  it('links every writable resource schema', () => {
    const { content } = zendeskLayoutPromptFile();
    for (const resource of resources) {
      assert.ok(content.includes(`/${resource.schema}`), `expected /${resource.schema}`);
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
    // A glob over a resource directory also matches _index.json (an array): guard on object type.
    for (const line of shell.split('\n').filter((entry) => /\*\.json/u.test(entry) && entry.startsWith('jq'))) {
      assert.match(line, /type == "object"/u, line);
    }
  });
});
