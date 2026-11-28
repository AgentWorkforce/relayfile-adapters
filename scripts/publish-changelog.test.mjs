import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fallbackEntries, persistChangelog, prepareRelease } from './publish-changelog.mjs';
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

test('a stable promotion keeps generated beta notes and checks new breaks against the last stable version', () => {
  const fixed = { section: 'Fixed', line: '- `@relayfile/core` fixes parsing.' };
  const beta = { ...core, version: '0.2.1-beta.1' };
  const preview = prepareRelease('## [Unreleased]\n', [beta], {
    ...options, prerelease: true, fallback: () => [fixed],
  });
  const promotion = { ...core, before: beta.version, version: '0.2.1', stableVersion: core.before, previousPrerelease: true };
  const stable = prepareRelease(preview.changelog, [promotion], { ...options, tag: 'adapters-r43' });
  assert.match(stable.notes, /fixes parsing/);
  const edited = preview.changelog.replace('### Fixed', '### Breaking\n\n- `@relayfile/core` removes parsing.\n\n### Fixed');
  assert.throws(() => prepareRelease(edited, [promotion], options), /minor bump/);
});

test('persisting onto a moving branch preserves concurrent notes and historical edits', () => {
  const original = pending + '\n## Older notes\n\nOld text.\n';
  const cut = prepareRelease(original, [core], options);
  const current = original.replace('changes its API.', 'changes its API.\n- `@relayfile/core` removes another API.')
    .replace('Old text.', 'Corrected text.');
  const result = persistChangelog(original, cut.changelog, current);
  const [remaining, released] = result.split('## [adapters-r42]');
  assert.match(remaining, /removes another API/);
  assert.doesNotMatch(remaining, /changes its API/);
  assert.match(released, /changes its API/);
  assert.doesNotMatch(released, /removes another API/);
  assert.match(released, /Corrected text/);
});

test('fallback covers source merged before bookkeeping and respects breaking-change footers', t => {
  const dir = mkdtempSync(join(tmpdir(), 'publish-fallback-'));
  const cwd = process.cwd();
  t.after(() => { process.chdir(cwd); rmSync(dir, { recursive: true, force: true }); });
  process.chdir(dir);
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  mkdirSync('packages/core', { recursive: true });
  writeFileSync('packages/core/package.json', '{\n  "version": "0.2.0"\n}');
  git('add', '.');
  git('commit', '-qm', 'initial version');
  const source = git('rev-parse', 'HEAD');
  writeFileSync('packages/core/api.js', 'export default 42;');
  git('add', '.');
  git('commit', '-qm', 'fix(core): change response', '-m', 'BREAKING CHANGE: responses are numbers');
  writeFileSync('packages/core/package.json', '{\n  "version": "0.2.1"\n}');
  git('commit', '-qam', 'chore(release): persist prepared version');
  const pkg = { ...core, dir: 'core', source, before: '0.2.1', version: '0.2.2' };
  assert.deepEqual(fallbackEntries(pkg), [{ section: 'Breaking', line: '- `@relayfile/core` change response' }]);
  assert.throws(() => prepareRelease('## [Unreleased]\n', [pkg], { ...options, fallback: fallbackEntries }), /minor bump/);
});
