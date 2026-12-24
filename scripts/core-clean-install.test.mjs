import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';

// Installs the packed adapter-core the way a consumer does, outside the
// workspace, where hoisted devDependencies would hide an eager tooling import.
const coreDir = fileURLToPath(new URL('../packages/core/', import.meta.url));
const POSTMAN_INSTALL = 'npm install @scalar/postman-to-openapi@^0.6.0';
const AJV_INSTALL = 'npm install ajv@^8.20.0';

const eventDeclaration = {
  providerId: 'widgets',
  revision: 1,
  nextSteps: 'Read the widget.',
  sourceWebhookTypes: ['widget.created'],
  filters: [],
  definition: {
    name: 'widgets.created',
    description: 'A widget was created.',
    delivery: ['webhook'],
    inputSchema: { type: 'object', properties: {} },
    payloadSchema: { type: 'object', properties: {} },
  },
};

let dir;
let installed;
const env = { ...process.env };
delete env.NODE_PATH;
delete env.NODE_OPTIONS;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'core-clean-install-'));
  const consumer = join(dir, 'consumer');
  await mkdir(consumer);
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'clean-consumer', private: true, type: 'module' }));
  const [{ filename }] = JSON.parse(execFileSync(
    'npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', dir],
    { cwd: coreDir, encoding: 'utf8', env },
  ));
  execFileSync(
    'npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', join(dir, filename)],
    { cwd: consumer, encoding: 'utf8', env },
  );
  installed = join(consumer, 'node_modules/@relayfile/adapter-core');
  await writeFile(join(dir, 'postman.mapping.yaml'), `adapter:
  name: widgets
  version: "1.0.0"
  source:
    postman: ./collection.json
webhooks:
  widget.created:
    path: /widgets/items/{{id}}.json
`);
  const widgets = join(dir, 'workspace/packages/widgets');
  await mkdir(join(widgets, 'src'), { recursive: true });
  await mkdir(join(widgets, 'dist'));
  await writeFile(join(widgets, 'package.json'), JSON.stringify({ name: '@relayfile/adapter-widgets', type: 'module' }));
  await writeFile(join(widgets, 'src/mcp-events.ts'), '');
  await writeFile(join(widgets, 'dist/mcp-events.js'), `export const mcpEvents = [${JSON.stringify(eventDeclaration)}];\n`);
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

function runNode(args) {
  const result = spawnSync(process.execPath, args, { cwd: join(dir, 'consumer'), encoding: 'utf8', env });
  assert.ifError(result.error);
  return result;
}

const evaluate = code => runNode(['--input-type=module', '--eval', code]);
const cli = (...args) => runNode([join(installed, 'dist/src/cli.js'), ...args]);

test('clean install omits the optional tooling packages', async () => {
  // The lockfile lists every installed copy, whatever its version or nesting.
  const { packages } = JSON.parse(await readFile(join(dir, 'consumer/package-lock.json'), 'utf8'));
  const paths = Object.keys(packages);
  assert.ok(paths.includes('node_modules/@relayfile/adapter-core'));
  assert.deepEqual(paths.filter(path => /(?:^|\/)node_modules\/(?:ajv|@scalar\/postman-to-openapi)$/.test(path)), []);
  // Also rule out copies reachable from outside the consumer project.
  const require = createRequire(join(installed, 'package.json'));
  for (const name of ['ajv', '@scalar/postman-to-openapi']) {
    assert.throws(() => require.resolve(name), { code: 'MODULE_NOT_FOUND' }, `${name} must not be resolvable`);
  }
  // Prove the lookup itself works from this location.
  assert.ok(require.resolve('yaml'));
});

test('every public entry point loads without the optional packages', async () => {
  const { name, exports } = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  const subpaths = Object.keys(exports).filter(subpath => subpath !== './package.json');
  for (const required of ['.', './ingest', './generate']) assert.ok(subpaths.includes(required));
  for (const subpath of subpaths) {
    const specifier = name + subpath.slice(1);
    const { status, stderr } = evaluate(`await import(${JSON.stringify(specifier)});`);
    assert.equal(status, 0, `import ${specifier} failed:\n${stderr}`);
  }
});

test('CLI help works without the optional packages', () => {
  const { status, stdout, stderr } = cli('help');
  assert.equal(status, 0, stderr);
  assert.match(stdout, /generate --spec <mapping>/);
});

test('Postman sources name the converter to install', () => {
  const mapping = join(dir, 'postman.mapping.yaml');
  const load = evaluate(`
    import { loadPostmanSpec } from '@relayfile/adapter-core/ingest';
    await loadPostmanSpec('./collection.json').catch(error => { console.log(error.message); });
  `);
  assert.equal(load.status, 0, load.stderr);
  assert.ok(load.stdout.includes(POSTMAN_INSTALL), load.stdout);
  for (const args of [
    ['generate', '--spec', mapping, '--outdir', join(dir, 'generated')],
    ['validate', '--spec', mapping],
  ]) {
    const { status, stderr } = cli(...args);
    assert.equal(status, 1);
    assert.ok(stderr.includes(POSTMAN_INSTALL), stderr);
  }
});

test('MCP event validation names ajv to install', () => {
  const validate = evaluate(`
    import { validateMcpEventDeclaration } from '@relayfile/adapter-core/generate';
    try { validateMcpEventDeclaration(${JSON.stringify(eventDeclaration)}); } catch (error) { console.log(error.message); }
  `);
  assert.equal(validate.status, 0, validate.stderr);
  assert.ok(validate.stdout.includes(AJV_INSTALL), validate.stdout);
  for (const command of ['generate', 'check']) {
    const { status, stderr } = cli('mcp-events', command, '--repo-root', join(dir, 'workspace'));
    assert.equal(status, 1);
    assert.ok(stderr.includes(AJV_INSTALL), stderr);
  }
});
