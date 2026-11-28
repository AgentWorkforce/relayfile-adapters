// Prepare the changelog and GitHub Release body before any registry writes.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { listPublishablePackages } from './resolve-publish-targets.mjs';

const sections = new Map(Object.entries({
  Added: 'minor', Changed: 'patch', Deprecated: 'minor', Fixed: 'patch',
  Security: 'patch', Removed: 'breaking', Breaking: 'breaking', Migration: 'patch',
}));

// Use only package-local, user-facing conventional commits since its version
// was assigned. Cross-package or nonconventional changes need curated notes.
function fallbackEntries(pkg) {
  const path = 'packages/' + pkg.dir;
  const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const base = git(['log', '-1', '--format=%H', '-G', '^  "version":', '--', path + '/package.json']);
  if (!base) return [];
  const subjects = git(['log', '--no-merges', '--format=%s', base + '..HEAD', '--', path]);
  const types = { feat: 'Added', fix: 'Fixed', perf: 'Changed', revert: 'Changed', security: 'Security' };
  return [...new Set(subjects.split('\n'))].flatMap(subject => {
    const match = /^(\w+)(?:\([^)]*\))?(!)?:\s+(.+)$/.exec(subject);
    if (!match) return [];
    const section = match[2] ? 'Breaking' : types[match[1]];
    return section ? [{ section, line: '- `' + pkg.name + '` ' + match[3] }] : [];
  });
}

export function prepareRelease(changelog, targets, { tag, date, prerelease, allNames, fallback = () => [] }) {
  const heading = /^## \[Unreleased\]$/gm;
  const matches = [...changelog.matchAll(heading)];
  if (matches.length !== 1) throw new Error('Expected one ## [Unreleased] heading');
  const start = matches[0].index + matches[0][0].length;
  const tail = changelog.slice(start);
  const end = tail.search(/^## /m);
  const pending = end < 0 ? tail : tail.slice(0, end);
  const history = end < 0 ? '' : tail.slice(end);
  const shipped = [];
  const retained = [];
  let section;
  let count = 0;
  const byName = new Map(targets.map(pkg => [pkg.name, pkg]));

  for (const line of pending.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('### ')) {
      if (section && !count) throw new Error('Empty changelog section: ' + section);
      section = line.slice(4);
      if (!sections.has(section)) throw new Error('Unknown changelog section: ' + section);
      count = 0;
      continue;
    }
    const entry = /^- `(@relayfile\/[\w.-]+)` (\S.*)$/.exec(line);
    if (!section || !entry || !allNames.has(entry[1])) {
      throw new Error('Expected a section and a bullet beginning with a workspace package name: ' + line);
    }
    count++;
    const pkg = byName.get(entry[1]);
    if (pkg) {
      shipped.push({ section, line });
    }
    if (!pkg || prerelease) retained.push({ section, line });
  }
  if (section && !count) throw new Error('Empty changelog section: ' + section);
  for (const pkg of targets) {
    let entries = shipped.filter(entry => entry.line.startsWith('- `' + pkg.name + '` '));
    if (!entries.length) {
      entries = fallback(pkg);
      shipped.push(...entries);
    }
    for (const { section } of entries) {
      const [major, minor, patch] = pkg.before.split(/[-+.]/).map(Number);
      const [nextMajor, nextMinor, nextPatch] = pkg.version.split(/[-+.]/).map(Number);
      const level = sections.get(section);
      // Existing-version publishes and promotions already have an assigned version.
      const sameBase = nextMajor === major && nextMinor === minor && nextPatch === patch;
      if (pkg.version !== pkg.before && !(sameBase && pkg.before.includes('-'))) {
        const required = level === 'breaking' ? (major ? 'major' : 'minor') : level;
        const changes = [nextMajor - major, nextMinor - minor, nextPatch - patch];
        const first = changes.findIndex(change => change !== 0);
        const actual = changes[first] > 0 ? 2 - first : -1;
        if (actual < ['patch', 'minor', 'major'].indexOf(required)) {
          throw new Error(pkg.name + ' ' + section + ' requires at least a ' + required + ' bump');
        }
      }
    }
  }
  const format = entries => [...sections.keys()].flatMap(name => {
    const lines = entries.filter(item => item.section === name).map(item => item.line);
    return lines.length ? ['### ' + name, '', ...lines, ''] : [];
  }).join('\n').trimEnd();
  const packages = targets.map(pkg => '- `' + pkg.name + '@' + pkg.version + '`').join('\n');
  const notes = ['### Published packages', packages, format(shipped)].filter(Boolean).join('\n\n');
  const cut = [changelog.slice(0, start), format(retained), '## [' + tag + '] - ' + date, notes, history.trimEnd()]
    .filter(Boolean).join('\n\n') + '\n';
  return { changelog: cut, notes };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const targets = process.env.RESOLVED_PACKAGES.split(/\s+/).filter(Boolean).map(dir => {
    const path = 'packages/' + dir + '/package.json';
    const { name, version } = JSON.parse(readFileSync(path));
    const { version: before } = JSON.parse(execFileSync('git', ['show', 'HEAD:' + path]));
    return { dir, name, version, before };
  });
  const allNames = new Set(listPublishablePackages().map(dir =>
    JSON.parse(readFileSync('packages/' + dir + '/package.json')).name));
  const prerelease = process.env.INPUT_TAG !== 'latest' || targets.some(pkg => pkg.version.includes('-'));
  const result = prepareRelease(readFileSync('CHANGELOG.md', 'utf8'), targets, {
    tag: process.env.RELEASE_TAG, date: new Date().toISOString().slice(0, 10), prerelease, allNames, fallback: fallbackEntries,
  });
  writeFileSync('CHANGELOG.md', result.changelog);
  writeFileSync(process.env.NOTES_FILE, result.notes + '\n');
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, result.notes + '\n', { flag: 'a' });
  writeFileSync(process.env.GITHUB_OUTPUT, 'prerelease=' + prerelease + '\n', { flag: 'a' });
}
