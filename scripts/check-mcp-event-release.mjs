#!/usr/bin/env node
// Verify the registry using the exact artifacts that will be published, outside the workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function checkMcpEventRelease({ tarballDir, packages }) {
  if (!packages.includes('mcp-events')) return { skipped: true };
  const artifacts = new Map();
  for (const slug of packages) {
    if (!/^[a-zA-Z0-9_-]+$/.test(slug)) throw new Error(`Invalid package slug: ${slug}`);
    const directory = resolve(tarballDir, slug);
    const files = (await readdir(directory)).filter(file => file.endsWith('.tgz'));
    if (files.length !== 1) throw new Error(`Expected one release tarball for ${slug}`);
    const path = join(directory, files[0]);
    const pkg = JSON.parse(execFileSync('tar', ['-xOzf', path, 'package/package.json'], { encoding: 'utf8' }));
    if (artifacts.has(pkg.name)) throw new Error(`Duplicate release package: ${pkg.name}`);
    artifacts.set(pkg.name, { path, pkg });
  }
  const registry = artifacts.get('@relayfile/mcp-events');
  if (!registry) throw new Error('Missing MCP registry tarball');
  const dependencies = { '@relayfile/mcp-events': `file:${registry.path}` };
  for (const [name, version] of Object.entries(registry.pkg.dependencies ?? {})) {
    if (!name.startsWith('@relayfile/')) continue;
    const artifact = artifacts.get(name);
    if (!artifact || artifact.pkg.version !== version) {
      throw new Error(`MCP registry requires its exact dependency release set: ${name}@${version}. Use a version bump, not version:none with skipped dependencies.`);
    }
    dependencies[name] = `file:${artifact.path}`;
  }
  assert.ok(dependencies['@relayfile/adapter-core'], 'Registry must depend on adapter-core');
  const installDir = await mkdtemp(join(tmpdir(), 'mcp release '));
  try {
    await writeFile(join(installDir, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies }));
    execFileSync('npm', ['install', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--package-lock=false'], {
      cwd: installDir, stdio: 'pipe', maxBuffer: 2 * 1024 * 1024,
    });
    await writeFile(join(installDir, 'smoke.mjs'), `
import assert from 'node:assert/strict';
import { MCP_EVENT_REGISTRY, MCP_EVENT_CATALOG_VERSION } from '@relayfile/mcp-events';
assert.equal(MCP_EVENT_REGISTRY.catalogVersion, MCP_EVENT_CATALOG_VERSION);
assert.ok(typeof MCP_EVENT_CATALOG_VERSION === 'string' && MCP_EVENT_CATALOG_VERSION.length > 0);
const entries = MCP_EVENT_REGISTRY.list();
assert.ok(entries.length > 0);
assert.equal(MCP_EVENT_REGISTRY.envelope().catalogVersion, MCP_EVENT_CATALOG_VERSION);
for (const entry of entries) {
  assert.equal(MCP_EVENT_REGISTRY.get(entry.name), entry);
  assert.equal(typeof entry.parseFilters, 'function');
  assert.equal(typeof entry.matches, 'function');
  assert.equal(typeof entry.projectFields, 'function');
  assert.equal(typeof entry.declaration.normalize, 'function');
  assert.equal(typeof entry.declaration.detail, 'function');
  assert.ok(entry.nextSteps && entry.sourceWebhookTypes.length);
}
console.log('MCP registry release tarball import passed: ' + entries.length + ' events');
`);
    const output = execFileSync(process.execPath, [join(installDir, 'smoke.mjs')], { cwd: installDir, encoding: 'utf8', stdio: 'pipe' });
    return { skipped: false, output: output.trim() };
  } finally {
    await rm(installDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await checkMcpEventRelease({
    tarballDir: process.argv[2],
    packages: (process.env.RESOLVED_PACKAGES ?? '').split(/[\s,]+/).filter(Boolean),
  });
  console.log(result.skipped ? 'No MCP registry release selected' : result.output);
}
