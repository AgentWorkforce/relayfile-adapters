import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkMcpEventRelease } from './check-mcp-event-release.mjs';

async function fixture({ missingCoreExport = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcp artifact fixtures '));
  async function pack(slug, manifest, source, files = {}) {
    const directory = join(root, 'source', slug, 'package');
    const destination = join(root, 'tarballs', slug);
    await mkdir(directory, { recursive: true });
    await mkdir(destination, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify({ type: 'module', ...manifest }));
    await writeFile(join(directory, 'index.js'), source);
    for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents);
    execFileSync('tar', ['-czf', join(destination, 'package.tgz'), '-C', join(root, 'source', slug), 'package']);
  }
  await pack('core', {
    name: '@relayfile/adapter-core', version: '1.0.0',
    exports: missingCoreExport ? { '.': './index.js' } : { '.': './index.js', './mcp-events': './index.js' },
  }, 'export const marker = "candidate-core";');
  await pack('mcp-events', {
    name: '@relayfile/mcp-events', version: '1.0.0', exports: './index.js',
    dependencies: { '@relayfile/adapter-core': '1.0.0' },
  }, `
import { marker } from '@relayfile/adapter-core/mcp-events';
if (marker !== 'candidate-core') throw new Error('Wrong core artifact');
const entry = { name: 'sample.updated', nextSteps: 'Read detail', sourceWebhookTypes: ['updated'],
  parseFilters: args => args, matches: () => true, projectFields: fields => ({ fields, truncated: false }), declaration: { normalize: async () => null, detail: event => event } };
export const MCP_EVENT_CATALOG_VERSION = 'fixture-version';
export const MCP_EVENT_REGISTRY = { catalogVersion: MCP_EVENT_CATALOG_VERSION, list: () => [entry],
  get: name => name === entry.name ? entry : undefined, envelope: () => ({ catalogVersion: MCP_EVENT_CATALOG_VERSION, events: [entry] }) };
`);
  return { root, tarballDir: join(root, 'tarballs') };
}

test('registry release imports exact tarball candidates outside workspace links', async () => {
  const data = await fixture();
  const previous = process.env.npm_config_offline;
  process.env.npm_config_offline = 'true';
  try {
    const result = await checkMcpEventRelease({ ...data, packages: ['core', 'mcp-events'] });
    assert.equal(result.skipped, false);
    assert.match(result.output, /1 events/);
  } finally {
    if (previous === undefined) delete process.env.npm_config_offline;
    else process.env.npm_config_offline = previous;
    await rm(data.root, { recursive: true, force: true });
  }
});

test('registry no-bump release refuses omitted already-published dependencies', async () => {
  const data = await fixture();
  try {
    await assert.rejects(checkMcpEventRelease({ ...data, packages: ['mcp-events'] }), /exact dependency release set/);
  } finally { await rm(data.root, { recursive: true, force: true }); }
});

test('workspace builds cannot hide a missing export in a release tarball', async () => {
  const data = await fixture({ missingCoreExport: true });
  const previous = process.env.npm_config_offline;
  process.env.npm_config_offline = 'true';
  try {
    await assert.rejects(checkMcpEventRelease({ ...data, packages: ['core', 'mcp-events'] }), /ERR_PACKAGE_PATH_NOT_EXPORTED/);
  } finally {
    if (previous === undefined) delete process.env.npm_config_offline;
    else process.env.npm_config_offline = previous;
    await rm(data.root, { recursive: true, force: true });
  }
});

test('other provider releases do not require registry artifacts', async () => {
  assert.deepEqual(await checkMcpEventRelease({ packages: ['github'] }), { skipped: true });
});
