#!/usr/bin/env node
// Fail when a workspace package would build against an installed copy of
// another workspace package instead of the one in this repository.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const packagesDir = join(repoRoot, 'packages');
const packages = readdirSync(packagesDir)
  .map((name) => join(packagesDir, name))
  .filter((dir) => existsSync(join(dir, 'package.json')))
  .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) }));
const workspaceDirs = new Map(packages.map(({ dir, manifest }) => [manifest.name, dir]));

/** The folder Node and TypeScript would use for `name` when imported from `dir`. */
function installedFolder(dir, name) {
  for (let at = dir; ; at = dirname(at)) {
    const candidate = join(at, 'node_modules', name);
    if (existsSync(candidate)) return candidate;
    if (at === repoRoot) return null;
  }
}

const problems = [];
let checked = 0;
for (const { dir, manifest } of packages) {
  const names = new Set(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .flatMap((section) => Object.keys(manifest[section] ?? {})));
  for (const name of names) {
    if (!workspaceDirs.has(name)) continue;
    checked += 1;
    const folder = installedFolder(dir, name);
    if (!folder) problems.push(`${manifest.name}: ${name} is not installed`);
    else if (realpathSync(folder) !== workspaceDirs.get(name)) problems.push(`${manifest.name}: ${name} comes from ${folder}`);
  }
}

if (problems.length > 0) {
  console.error('These packages would not build against the packages in this repository:');
  for (const problem of problems) console.error(`- ${problem}`);
  process.exit(1);
}
console.log(`All ${checked} dependencies between workspace packages resolve to this repository.`);
