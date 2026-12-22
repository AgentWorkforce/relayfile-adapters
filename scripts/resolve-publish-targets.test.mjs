import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { promisify } from 'node:util';
import test from 'node:test';

const execFileAsync = promisify(execFile);
const corePackage = JSON.parse(readFileSync(new URL('../packages/core/package.json', import.meta.url), 'utf8'));
const publishedCoreVersion = `${corePackage.name}@${corePackage.version}`;

function publishedVersionsExcept(...excluded) {
  const packagesRoot = new URL('../packages/', import.meta.url);
  return readdirSync(packagesRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()).flatMap(entry => {
    try {
      const pkg = JSON.parse(readFileSync(new URL(`${entry.name}/package.json`, packagesRoot), 'utf8'));
      return excluded.includes(entry.name) ? [] : [`${pkg.name}@${pkg.version}`];
    } catch { return []; }
  }).join(' ');
}

async function resolveTargets(input, env = {}) {
  const { stdout } = await execFileAsync('node', [
    'scripts/resolve-publish-targets.mjs',
    input,
  ], {
    env: { ...process.env, ...env },
  });
  const match = stdout.match(/^packages=(.*)$/m);
  assert.ok(match, `expected packages= output, got ${stdout}`);
  return match[1].trim().split(/\s+/);
}

async function resolveTargetsRaw(input, env = {}) {
  return execFileAsync('node', [
    'scripts/resolve-publish-targets.mjs',
    input,
  ], {
    env: { ...process.env, ...env },
  });
}

function assertBefore(list, dependency, dependent) {
  const dependencyIndex = list.indexOf(dependency);
  const dependentIndex = list.indexOf(dependent);
  assert.notEqual(dependencyIndex, -1, `expected ${dependency} in ${list.join(' ')}`);
  assert.notEqual(dependentIndex, -1, `expected ${dependent} in ${list.join(' ')}`);
  assert.ok(
    dependencyIndex < dependentIndex,
    `expected ${dependency} before ${dependent} in ${list.join(' ')}`,
  );
}

test('publish all orders internal dependencies before dependents', async () => {
  const list = await resolveTargets('all');

  for (const dependent of [
    'azure-blob',
    'box',
    'dropbox',
    'gcs',
    'github',
    'gmail',
    'google-drive',
    'onedrive',
    'postgres',
    'redis',
    's3',
    'sharepoint',
  ]) {
    assertBefore(list, 'core', dependent);
  }
});

test('explicit mixed package input is topologically sorted', async () => {
  const list = await resolveTargets('github,core');

  assert.deepEqual(list, ['core', 'github']);
});

test('group aliases include required internal dependencies', async () => {
  const list = await resolveTargets('storage');

  assertBefore(list, 'core', 'azure-blob');
  assertBefore(list, 'core', 'sharepoint');
});

test('explicit package input includes required internal dependencies', async () => {
  const list = await resolveTargets('github');

  assert.deepEqual(list, ['core', 'github']);
});

test('current-version publish skips already-published internal dependencies', async () => {
  const list = await resolveTargets('gitlab', {
    INPUT_VERSION: 'none',
    RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedCoreVersion,
  });

  assert.deepEqual(list, ['gitlab']);
});

test('current-version publish exits cleanly when every resolved package is already published', async () => {
  const result = await resolveTargetsRaw('core', {
    INPUT_VERSION: 'none',
    RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedCoreVersion,
  });

  assert.equal(result.stdout, 'packages=\n');
  assert.match(result.stderr, /nothing to publish/);
});

test('missing current-version publish skips already-published internal dependencies', async () => {
  const list = await resolveTargets('missing', {
    INPUT_VERSION: 'none',
    RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedCoreVersion,
  });

  assert.ok(list.includes('gitlab'), `expected gitlab in ${list.join(' ')}`);
  assert.ok(!list.includes('core'), `did not expect core in ${list.join(' ')}`);
});

test('versioned missing registry releases retain the same dependency set as explicit selection', async () => {
  for (const version of ['patch', 'minor']) {
    const env = { INPUT_VERSION: version, RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedVersionsExcept('mcp-events') };
    const list = await resolveTargets('missing', env);
    assert.deepEqual(list, ['core', 'github', 'gitlab', 'jira', 'linear', 'notion', 'slack', 'mcp-events']);
    assert.deepEqual(list, await resolveTargets('mcp-events', env));
  }
});

test('missing current-version registry releases still omit already-published dependencies', async () => {
  const list = await resolveTargets('missing', {
    INPUT_VERSION: 'none', RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedVersionsExcept('mcp-events'),
  });
  assert.deepEqual(list, ['mcp-events']);
});

test('a missing token does not discard explicitly named versioned packages', async () => {
  const env = { INPUT_VERSION: 'minor', RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedVersionsExcept() };
  assert.deepEqual(await resolveTargets('missing,github', env), await resolveTargets('github', env));
});

test('releasing the registry selects exactly its dependency set, registry last', async () => {
  const list = await resolveTargets('mcp-events', { INPUT_VERSION: 'minor' });
  assert.deepEqual([...list].sort(), ['core', 'github', 'gitlab', 'jira', 'linear', 'mcp-events', 'notion', 'slack']);
  assert.equal(list.at(-1), 'mcp-events');
  assert.ok((await resolveTargets('all')).includes('mcp-events'));
});

const hold = { RESOLVE_PUBLISH_TARGETS_EXTRA_HOLDS: 'mcp-events' };

test('a first-release hold excludes the package from all, missing and groups', async () => {
  for (const input of ['all', 'missing', 'devtools', 'messaging', 'pm']) {
    const list = await resolveTargets(input, { ...hold, RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: '' });
    assert.ok(!list.includes('mcp-events'), `held package selected by ${input}`);
    assert.ok(list.includes('core'));
  }
  assert.deepEqual(await resolveTargets('github', hold), ['core', 'github']);
});

test('naming a held package, or one that depends on it, is refused with a clear reason', async () => {
  await assert.rejects(resolveTargetsRaw('mcp-events', hold), error => {
    assert.match(error.stderr, /"mcp-events" is held: .*owner approval/);
    return true;
  });
  await assert.rejects(resolveTargetsRaw('github', { RESOLVE_PUBLISH_TARGETS_EXTRA_HOLDS: 'core' }), error => {
    assert.match(error.stderr, /Cannot release "github": dependency "core" is held/);
    return true;
  });
});

test('missing is a successful no-op when only a held package would be new', async () => {
  const result = await resolveTargetsRaw('missing', { ...hold, RESOLVE_PUBLISH_TARGETS_NPM_PUBLISHED: publishedVersionsExcept('mcp-events') });
  assert.equal(result.stdout, 'packages=\n');
  assert.match(result.stderr, /nothing to publish/);
});
