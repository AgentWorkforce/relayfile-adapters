import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const repo = fileURLToPath(new URL('../', import.meta.url));

test('legacy missing dry run skips held packages before registry lookup and keeps unrelated candidates', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'publish-missing-hold-'));
  const core = JSON.parse(await readFile(new URL('../packages/core/package.json', import.meta.url), 'utf8'));
  try {
    const preload = join(scratch, 'registry-stub.mjs');
    await writeFile(preload, `
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
childProcess.spawnSync = () => { throw new Error('This test must never invoke a publisher'); };
syncBuiltinESMExports();
globalThis.fetch = async input => {
  const url = new URL(input);
  assert.equal(url.origin, 'https://registry.npmjs.org');
  const path = decodeURIComponent(url.pathname);
  assert.ok(!path.includes('@relayfile/mcp-events/'), 'held package reached registry lookup');
  return { status: path === ${JSON.stringify(`/${core.name}/${core.version}`)} ? 404 : 200 };
};
`);
    const { stdout } = await exec(process.execPath, ['--import', preload, 'scripts/publish-missing.mjs', '--dry-run'], { cwd: repo, env: { ...process.env, RESOLVE_PUBLISH_TARGETS_EXTRA_HOLDS: 'mcp-events' } });
    assert.match(stdout, /@relayfile\/mcp-events \(held: .*owner approval/);
    const candidates = stdout.split('Missing — to publish (1):')[1];
    assert.ok(candidates, stdout);
    assert.ok(candidates.includes(`${core.name}@${core.version}`));
    assert.ok(!candidates.includes('@relayfile/mcp-events'));
    assert.match(stdout, /--dry-run: not invoking npm publish/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
