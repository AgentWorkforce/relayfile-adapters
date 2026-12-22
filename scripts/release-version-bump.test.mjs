import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CORE = '@fixture/core';

/** The exact shell script of a publish.yml step, so the test follows the workflow. */
async function workflowStep(name) {
  const lines = (await readFile(new URL('../.github/workflows/publish.yml', import.meta.url), 'utf8')).split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `publish.yml has a "${name}" step`);
  const body = lines.findIndex((line, index) => index > start && line.trim() === 'run: |');
  const indent = lines[body].search(/\S/);
  const script = [];
  for (const line of lines.slice(body + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    script.push(line.slice(indent + 2));
  }
  return script.join('\n');
}

const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

// Bumping core makes it stop satisfying the ranges its dependents still carry.
// npm must not then install the previously published core for them: the release
// build would compile each dependent against that old copy.
test('the release version bump keeps dependents on the workspace core', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'release-bump-')));
  let requests = 0;
  let tarball;
  const registry = createServer((request, response) => {
    requests += 1;
    if (request.url.endsWith('.tgz')) return response.end(tarball);
    if (decodeURIComponent(request.url) !== `/${CORE}`) return response.writeHead(404).end('{}');
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({
      name: CORE,
      'dist-tags': { latest: '0.1.0' },
      versions: {
        '0.1.0': {
          name: CORE,
          version: '0.1.0',
          dist: {
            tarball: `http://127.0.0.1:${registry.address().port}/core-0.1.0.tgz`,
            integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
          },
        },
      },
    }));
  });
  try {
    await new Promise((resolve) => registry.listen(0, '127.0.0.1', resolve));
    await mkdir(join(root, 'packages/core'), { recursive: true });
    await mkdir(join(root, 'packages/dependent'), { recursive: true });
    await writeJson(join(root, 'package.json'), { name: 'fixture', private: true, workspaces: ['packages/*'] });
    await writeJson(join(root, 'packages/core/package.json'), { name: CORE, version: '0.1.0' });
    await writeJson(join(root, 'packages/dependent/package.json'), {
      name: '@fixture/dependent', version: '0.1.0', dependencies: { [CORE]: '^0.1.0' },
    });
    const env = {
      ...process.env,
      npm_config_registry: `http://127.0.0.1:${registry.address().port}/`,
      npm_config_cache: join(root, '.npm-cache'),
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    };
    await run('npm', ['pack', '--pack-destination', root], { cwd: join(root, 'packages/core'), env });
    tarball = await readFile(join(root, 'fixture-core-0.1.0.tgz'));
    await run('npm', ['install'], { cwd: root, env });
    requests = 0;

    await run('bash', ['-c', await workflowStep('Version packages')], {
      cwd: root, env: { ...env, INPUT_VERSION: 'minor', RESOLVED_PACKAGES: 'core dependent' },
    });

    for (const name of ['core', 'dependent']) {
      assert.equal(JSON.parse(await readFile(join(root, 'packages', name, 'package.json'), 'utf8')).version, '0.2.0');
    }
    assert.equal(existsSync(join(root, 'packages/dependent/node_modules', CORE)), false, 'the published core was installed inside the dependent');
    assert.equal(await realpath(join(root, 'node_modules', CORE)), join(root, 'packages/core'));
    assert.equal(requests, 0, 'the bump does not contact the registry');
  } finally {
    registry.close();
    registry.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
});
