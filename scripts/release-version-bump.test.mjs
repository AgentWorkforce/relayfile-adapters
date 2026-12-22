import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const workflow = (await readFile(join(repoRoot, '.github/workflows/publish.yml'), 'utf8')).split('\n');
const tsc = join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin/tsc');
const CORE = '@relayfile/adapter-core';
const GUARD_STEP = 'Check packages build against this repository';
const BUILD_STEP = 'Build packages with release versions';

/** One publish.yml step: its line numbers, `if` and exact shell script. */
function step(name) {
  const start = workflow.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `publish.yml has a "${name}" step`);
  const dash = workflow[start].indexOf('-');
  const length = workflow.slice(start + 1).findIndex((line) => line.trim() && line.search(/\S/) <= dash);
  const lines = workflow.slice(start + 1, length === -1 ? undefined : start + 1 + length);
  const at = lines.findIndex((line) => line.trim().startsWith('run:'));
  const inline = lines[at].trim().slice('run:'.length).trim();
  const indent = lines[at].search(/\S/) + 2;
  return {
    start,
    condition: lines.find((line) => line.trim().startsWith('if:'))?.trim(),
    script: inline === '|' ? lines.slice(at + 1).map((line) => line.slice(indent)).join('\n') : inline,
  };
}

const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));
const writeJson = (path, value) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`);

/** A local npm registry holding the "already published" version of every package. */
async function startRegistry(packages, tarballs) {
  const files = new Map();
  for (const file of await readdir(tarballs)) files.set(`/${file}`, await readFile(join(tarballs, file)));
  const server = createServer((request, response) => {
    if (files.has(request.url)) return response.end(files.get(request.url));
    const manifest = packages.find(({ name }) => `/${name}` === decodeURIComponent(request.url));
    if (!manifest) return response.writeHead(404).end('{}');
    const path = `/${manifest.name.slice(1).replace('/', '-')}-${manifest.version}.tgz`;
    const dist = {
      tarball: `http://127.0.0.1:${server.address().port}${path}`,
      integrity: `sha512-${createHash('sha512').update(files.get(path)).digest('base64')}`,
    };
    response.setHeader('content-type', 'application/json');
    return response.end(JSON.stringify({
      name: manifest.name,
      'dist-tags': { latest: manifest.version },
      versions: { [manifest.version]: { ...manifest, dist } },
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// Release run 51026900105: bumping core made it stop satisfying the ranges its
// dependents still carried, so `npm version` installed the previously published
// core inside each of them and the build compiled against that old copy.
test('a registry release builds every package against the bumped workspace core', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'release-bump-')));
  let registry;
  try {
    const { stdout } = await run('node', ['scripts/resolve-publish-targets.mjs', 'mcp-events'], {
      cwd: repoRoot, env: { ...process.env, INPUT_VERSION: 'minor' },
    });
    const set = stdout.match(/^packages=(.*)$/m)[1].split(/[\s,]+/).filter(Boolean);
    assert.ok(set.includes('core') && set.includes('gitlab') && set.at(-1) === 'mcp-events', `release set: ${set}`);

    // The real names, versions and internal ranges, with one-line sources.
    const manifests = await Promise.all(set.map((dir) => readJson(join(repoRoot, 'packages', dir, 'package.json'))));
    const names = new Set(manifests.map(({ name }) => name));
    const packages = manifests.map(({ name, version, dependencies = {} }) => ({
      name, version, type: 'module',
      exports: { './mcp-events': { types: './dist/index.d.ts', import: './dist/index.js' } },
      dependencies: Object.fromEntries(Object.entries(dependencies).filter(([dependency]) => names.has(dependency))),
    }));
    await mkdir(join(root, 'scripts'));
    for (const script of ['sync-internal-dependencies.mjs', 'check-workspace-links.mjs']) {
      await copyFile(join(repoRoot, 'scripts', script), join(root, 'scripts', script));
    }
    await writeJson(join(root, 'package.json'), { name: 'fixture', private: true, workspaces: ['packages/*'] });
    for (const [index, dir] of set.entries()) {
      const cwd = join(root, 'packages', dir);
      await mkdir(join(cwd, 'src'), { recursive: true });
      await mkdir(join(cwd, 'dist'));
      await writeJson(join(cwd, 'package.json'), packages[index]);
      await writeJson(join(cwd, 'tsconfig.json'), {
        compilerOptions: { module: 'Node16', target: 'ES2022', strict: true, declaration: true, rootDir: 'src', outDir: 'dist', types: [] },
        include: ['src'],
      });
      const internal = Object.keys(packages[index].dependencies);
      await writeFile(join(cwd, 'src/index.ts'), dir === 'core'
        ? 'export const addedInThisRelease = true;\n'
        : internal.map((name, i) => `export { addedInThisRelease as from${i} } from "${name}/mcp-events";`)
          .concat(`export { addedInThisRelease } from "${CORE}/mcp-events";\n`).join('\n'));
      // What npm already has predates the new export.
      await writeFile(join(cwd, 'dist/index.js'), 'export const published = true;\n');
      await writeFile(join(cwd, 'dist/index.d.ts'), 'export declare const published = true;\n');
    }

    const env = {
      ...process.env,
      npm_config_cache: join(root, '.npm-cache'),
      npm_config_audit: 'false',
      npm_config_fund: 'false',
      npm_config_update_notifier: 'false',
    };
    const tarballs = join(root, 'published');
    await mkdir(tarballs);
    await run('npm', ['pack', '--workspaces', '--ignore-scripts', '--pack-destination', tarballs], { cwd: root, env });
    registry = await startRegistry(packages, tarballs);
    env.npm_config_registry = `http://127.0.0.1:${registry.address().port}/`;
    await run('npm', ['install'], { cwd: root, env });

    // Every step between resolving the set and building it that touches versions.
    for (const name of ['Version packages', 'Sync internal dependency specifiers', 'Reconcile release lockfile']) {
      assert.ok(step(name).start < step(BUILD_STEP).start, `"${name}" runs before the build`);
      await run('bash', ['-c', step(name).script], {
        cwd: root, env: { ...env, INPUT_VERSION: 'minor', RESOLVED_PACKAGES: set.join(' ') },
      });
    }

    const core = await readJson(join(root, 'packages/core/package.json'));
    assert.notEqual(core.version, packages[set.indexOf('core')].version, 'core was bumped');
    const failures = [];
    for (const dir of set) {
      const cwd = join(root, 'packages', dir);
      if (dir !== 'core') {
        const { dependencies } = await readJson(join(cwd, 'package.json'));
        assert.equal(dependencies[CORE].replace('^', ''), core.version, `${dir} asks for the bumped core`);
        if (existsSync(join(cwd, 'node_modules', CORE))) failures.push(`${dir}: has its own copy of the published core`);
      }
      await run('node', [tsc, '-p', 'tsconfig.json'], { cwd }).catch(({ stdout: output }) => failures.push(`${dir}: ${output.trim()}`));
    }
    assert.deepEqual(failures, []);
    await run('bash', ['-c', step(GUARD_STEP).script], { cwd: root });
  } finally {
    registry?.close();
    registry?.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
});

test('the release stops when a package has its own copy of a workspace package', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'release-links-')));
  try {
    await mkdir(join(root, 'scripts'));
    await copyFile(join(repoRoot, 'scripts/check-workspace-links.mjs'), join(root, 'scripts/check-workspace-links.mjs'));
    await mkdir(join(root, 'packages/core'), { recursive: true });
    await mkdir(join(root, 'packages/gitlab'), { recursive: true });
    await mkdir(join(root, 'node_modules/@relayfile'), { recursive: true });
    await writeJson(join(root, 'packages/core/package.json'), { name: CORE, version: '0.2.0' });
    await writeJson(join(root, 'packages/gitlab/package.json'), { name: '@relayfile/adapter-gitlab', version: '0.2.0', dependencies: { [CORE]: '^0.2.0' } });
    const check = () => run('bash', ['-c', step(GUARD_STEP).script], { cwd: root });

    await assert.rejects(check(), ({ stderr }) => /adapter-gitlab: @relayfile\/adapter-core is not installed/.test(stderr));
    await symlink(join(root, 'packages/core'), join(root, 'node_modules', CORE));
    assert.match((await check()).stdout, /All 1 dependencies/);
    await mkdir(join(root, 'packages/gitlab/node_modules', CORE), { recursive: true });
    await assert.rejects(check(), ({ stderr }) => /adapter-gitlab: @relayfile\/adapter-core comes from .*packages\/gitlab\/node_modules/.test(stderr));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a dry run also checks and builds the packages with their release versions', () => {
  assert.ok(step('Reconcile release lockfile').start < step(GUARD_STEP).start && step(GUARD_STEP).start < step(BUILD_STEP).start);
  for (const name of [GUARD_STEP, BUILD_STEP]) assert.doesNotMatch(step(name).condition, /dry_run/);
});
