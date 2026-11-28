import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { prepareRelease } from './publish-changelog.mjs';
import { listPublishablePackages } from './resolve-publish-targets.mjs';

const core = { name: '@relayfile/core', before: '0.2.0', version: '0.3.0' };
const options = { tag: 'adapters-r42', date: '2026-11-28', allNames: new Set([core.name, '@relayfile/other']) };
const pending = '## [Unreleased]\n\n### Breaking\n\n- `@relayfile/core` changes its API.\n\n### Fixed\n\n- `@relayfile/other` fixes a bug.\n';
test('partial release cuts only selected notes, preserving history', () => {
  const history = '## Older notes\n\n### Fixed\n\n- Legacy text.\n';
  const result = prepareRelease(pending + '\n' + history, [core], options);
  const [remaining, cut] = result.changelog.split('## [adapters-r42]');
  assert.match(remaining, /other/);
  assert.doesNotMatch(remaining, /changes its API/);
  assert.match(result.notes, /@relayfile\/core@0\.3\.0/);
  assert.doesNotMatch(result.notes, /other|Legacy/);
  assert.ok(cut.endsWith(history));
});
test('prereleases retain notes for stable', () => {
  const result = prepareRelease(pending, [core], { ...options, prerelease: true });
  assert.match(result.changelog.split('## [adapters-r42]')[0], /changes its API/);
});
test('rejects malformed entries and undersized bumps before publishing', () => {
  assert.throws(() => prepareRelease(pending, [{ ...core, version: '0.2.1' }], options), /minor bump/);
  assert.throws(() => prepareRelease(pending.replace('@relayfile/core', 'typo'), [core], options), /workspace package/);
  assert.throws(() => prepareRelease(pending + '### Added\n', [core], options), /Empty changelog section/);
});
test('validates the checked-in pending section against publishable package names', () => {
  const allNames = new Set(listPublishablePackages().map(dir =>
    JSON.parse(readFileSync('packages/' + dir + '/package.json')).name));
  prepareRelease(readFileSync('CHANGELOG.md', 'utf8'), [], { ...options, allNames });
});
test('package fallback notes obey the same release level as curated entries', () => {
  const opts = { ...options, fallback: () => [{ section: 'Added', line: '- `@relayfile/core` adds search.' }] };
  const empty = '## [Unreleased]\n';
  assert.match(prepareRelease(empty, [core], opts).notes, /adds search/);
  assert.throws(() => prepareRelease(empty, [{ ...core, version: '0.2.1' }], opts), /minor bump/);
});
