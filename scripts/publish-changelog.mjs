// Prepare the changelog and GitHub Release body before any registry writes.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { listPublishablePackages } from './resolve-publish-targets.mjs';

const sections = new Map(Object.entries({
  Added: 'minor', Changed: 'patch', Deprecated: 'minor', Fixed: 'patch',
  Security: 'patch', Removed: 'breaking', Breaking: 'breaking', Migration: 'patch',
}));

// Use only package-local, user-facing conventional commits since its version
// was assigned. Cross-package or nonconventional changes need curated notes.
export function fallbackEntries(pkg) {
  const path = 'packages/' + pkg.dir;
  const git = args => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const base = pkg.source ?? git(['log', '-1', '--format=%H', '-G', '^  "version":', '--', path + '/package.json']);
  if (!base) return [];
  const log = git(['log', '--no-merges', '-z', '--format=%B', base + '..HEAD', '--', path]);
  const types = { feat: 'Added', fix: 'Fixed', perf: 'Changed', revert: 'Changed', security: 'Security' };
  const entries = new Map();
  for (const message of log.split('\0')) {
    const [subject, ...body] = message.split('\n');
    const match = /^(\w+)(?:\([^)]*\))?(!)?:\s+(.+)$/.exec(subject);
    if (!match) continue;
    const breaking = match[2] || body.some(line => /^BREAKING[ -]CHANGE:\s/.test(line));
    const section = breaking ? 'Breaking' : types[match[1]];
    const line = '- `' + pkg.name + '` ' + match[3];
    if (section) entries.set(section + line, { section, line });
  }
  return [...entries.values()];
}

function splitChangelog(changelog) {
  const heading = /^## \[Unreleased\]$/gm;
  const matches = [...changelog.matchAll(heading)];
  if (matches.length !== 1) throw new Error('Expected one ## [Unreleased] heading');
  const start = matches[0].index + matches[0][0].length;
  const tail = changelog.slice(start);
  const end = tail.search(/^## /m);
  const pending = end < 0 ? tail : tail.slice(0, end);
  const history = end < 0 ? '' : tail.slice(end);
  return { intro: changelog.slice(0, start), pending, history };
}

function parseEntries(pending, allNames) {
  const entries = [];
  let section;
  let count = 0;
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
    if (!section || !entry || (allNames && !allNames.has(entry[1]))) {
      throw new Error('Expected a section and a bullet beginning with a workspace package name: ' + line);
    }
    count++;
    entries.push({ section, line, name: entry[1] });
  }
  if (section && !count) throw new Error('Empty changelog section: ' + section);
  return entries;
}

const format = entries => [...sections.keys()].flatMap(name => {
    const lines = entries.filter(item => item.section === name).map(item => item.line);
    return lines.length ? ['### ' + name, '', ...lines, ''] : [];
  }).join('\n').trimEnd();

// Apply only the prepared cut to a branch that advanced while npm was publishing.
export function persistChangelog(original, prepared, current) {
  const base = splitChangelog(original);
  const cut = splitChangelog(prepared);
  const tip = splitChangelog(current);
  const oldHistory = base.history.trimEnd();
  if (!cut.history.trimEnd().endsWith(oldHistory)) throw new Error('Unexpected release history change');
  const preparedHistory = cut.history.trimEnd();
  const released = preparedHistory.slice(0, preparedHistory.length - oldHistory.length).trimEnd();
  const key = entry => entry.section + '\0' + entry.line;
  const before = new Set(parseEntries(base.pending).map(key));
  const after = parseEntries(cut.pending);
  const kept = new Set(after.map(key));
  const pending = parseEntries(tip.pending).filter(entry => !before.has(key(entry)) || kept.has(key(entry)));
  const present = new Set(pending.map(key));
  pending.push(...after.filter(entry => !before.has(key(entry)) && !present.has(key(entry))));
  return [tip.intro, format(pending), released, tip.history.trimEnd()].filter(Boolean).join('\n\n') + '\n';
}

export function prepareRelease(changelog, targets, { tag, date, prerelease, allNames, fallback = () => [] }) {
  const { intro, pending, history } = splitChangelog(changelog);
  const curated = parseEntries(pending, allNames);
  const names = new Set(targets.map(pkg => pkg.name));
  const shipped = curated.filter(entry => names.has(entry.name));
  const retained = curated.filter(entry => prerelease || !names.has(entry.name));
  for (const pkg of targets) {
    let entries = shipped.filter(entry => entry.line.startsWith('- `' + pkg.name + '` '));
    if (!entries.length || pkg.previousPrerelease) {
      const generated = fallback(pkg).filter(note =>
        !entries.some(entry => entry.section === note.section && entry.line === note.line));
      shipped.push(...generated);
      if (prerelease) retained.push(...generated);
      entries = [...entries, ...generated];
    }
    for (const { section } of entries) {
      const baseline = pkg.stableVersion ?? pkg.before;
      const [major, minor, patch] = baseline.split(/[-+.]/).map(Number);
      const [nextMajor, nextMinor, nextPatch] = pkg.version.split(/[-+.]/).map(Number);
      const level = sections.get(section);
      if (pkg.version !== baseline || pkg.previousPrerelease) {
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
  const packages = targets.map(pkg => '- `' + pkg.name + '@' + pkg.version + '`').join('\n');
  const notes = ['### Published packages', packages, format(shipped)].filter(Boolean).join('\n\n');
  const cut = [intro, format(retained), '## [' + tag + '] - ' + date, notes, history.trimEnd()]
    .filter(Boolean).join('\n\n') + '\n';
  return { changelog: cut, notes };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ledger = '.publish-history.json';
  const published = existsSync(ledger) ? JSON.parse(readFileSync(ledger)) : {};
  const source = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const targets = process.env.RESOLVED_PACKAGES.split(/\s+/).filter(Boolean).map(dir => {
    const path = 'packages/' + dir + '/package.json';
    const { name, version } = JSON.parse(readFileSync(path));
    const { version: before } = JSON.parse(execFileSync('git', ['show', 'HEAD:' + path]));
    const previous = published[name];
    if (!previous && before.includes('-')) throw new Error('Missing stable baseline for ' + name);
    return { dir, name, version, before, stableVersion: previous?.stableVersion ?? before,
      source: previous?.source, previousPrerelease: previous?.prerelease };
  });
  const allNames = new Set(listPublishablePackages().map(dir =>
    JSON.parse(readFileSync('packages/' + dir + '/package.json')).name));
  const prerelease = process.env.INPUT_TAG !== 'latest' || targets.some(pkg => pkg.version.includes('-'));
  const result = prepareRelease(readFileSync('CHANGELOG.md', 'utf8'), targets, {
    tag: process.env.RELEASE_TAG, date: new Date().toISOString().slice(0, 10), prerelease, allNames, fallback: fallbackEntries,
  });
  for (const pkg of targets) {
    published[pkg.name] = { source, stableVersion: prerelease ? pkg.stableVersion : pkg.version, prerelease };
  }
  writeFileSync(ledger, JSON.stringify(published, null, 2) + '\n');
  writeFileSync('CHANGELOG.md', result.changelog);
  writeFileSync(process.env.NOTES_FILE, result.notes + '\n');
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, result.notes + '\n', { flag: 'a' });
  writeFileSync(process.env.GITHUB_OUTPUT, 'prerelease=' + prerelease + '\n', { flag: 'a' });
}
