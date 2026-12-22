import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkMcpEventRelease } from './check-mcp-event-release.mjs';

test('core-only release neither selects nor bumps the aggregate and keeps its snapshot', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'mcp core-only ')));
  try {
    for (const path of ['scripts', 'packages/core', 'packages/mcp-events/src']) await mkdir(join(root, path), { recursive: true });
    for (const script of ['resolve-publish-targets.mjs', 'sync-internal-dependencies.mjs'])
      await copyFile(new URL(`./${script}`, import.meta.url), join(root, 'scripts', script));
    await writeFile(join(root, 'packages/core/package.json'), JSON.stringify({ name: '@relayfile/adapter-core', version: '0.10.1' }));
    const registry = { name: '@relayfile/mcp-events', version: '0.1.0', dependencies: { '@relayfile/adapter-core': '0.10.0' } };
    const manifest = join(root, 'packages/mcp-events/package.json');
    const snapshot = join(root, 'packages/mcp-events/src/catalog.generated.ts');
    await writeFile(manifest, JSON.stringify(registry));
    await writeFile(snapshot, 'export const MCP_EVENT_CATALOG_VERSION = "published-snapshot";');
    execFileSync(process.execPath, [join(root, 'scripts/sync-internal-dependencies.mjs')], { cwd: root });
    const after = JSON.parse(await readFile(manifest, 'utf8'));
    assert.equal(after.version, registry.version);
    assert.equal(after.dependencies['@relayfile/adapter-core'], '0.10.1');
    assert.equal(await readFile(snapshot, 'utf8'), 'export const MCP_EVENT_CATALOG_VERSION = "published-snapshot";');
    const selection = execFileSync(process.execPath, [join(root, 'scripts/resolve-publish-targets.mjs'), 'core'], {
      cwd: root, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, INPUT_VERSION: 'patch' },
    });
    assert.equal(selection, 'packages=core\n');
    assert.deepEqual(await checkMcpEventRelease({ packages: ['core'] }), { skipped: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});
