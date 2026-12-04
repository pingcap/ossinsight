import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepositoryChecker } from './collection-verifier.mjs';

function fixture(responses, tokens = ['fixture-a', 'fixture-b']) {
  const calls = [];
  const check = createRepositoryChecker(tokens, async (url, options) => {
    calls.push({ url, ...options });
    assert.ok(responses.length, 'unexpected request');
    return responses.shift();
  });
  return { calls, check };
}

function moved(location) {
  return new Response(null, { status: 301, headers: { location } });
}

test('valid repositories can be checked anonymously and invalid names never issue a request', async () => {
  const { check, calls } = fixture([new Response(), new Response(null, { status: 404 })], []);
  for (const name of ['incomplete', 'project/.', 'project/..', 'group/project/files', 'group/project?sort']) {
    await assert.rejects(check(name), TypeError);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await check('group/.github'), { exists: true, renamed: false });
  assert.deepEqual(await check('group/missing'), { exists: false, renamed: false });
  assert.ok(calls.every(c => !c.headers.Authorization && c.redirect === 'manual'));
});

test('only canonical GitHub repository endpoints receive a rename lookup', async () => {
  for (const path of ['/repositories/123', '/repos/group/renamed']) {
    const { check, calls } = fixture([
      moved(path.startsWith('/repos/') ? path : 'https://api.github.com' + path),
      Response.json({ full_name: 'group/renamed' }),
    ]);
    assert.deepEqual(await check('group/original'), { exists: true, renamed: true, newName: 'group/renamed' });
    assert.deepEqual(calls.map(c => c.url), ['https://api.github.com/repos/group/original', 'https://api.github.com' + path]);
    assert.deepEqual(calls.map(c => c.headers.Authorization), ['token fixture-a', 'token fixture-b']);
    assert.ok(calls.every(c => c.redirect === 'manual'));
  }
});

test('unrelated destinations and non-repository endpoints never receive a second request', async () => {
  for (const location of [
    'https://example.invalid/repositories/123', 'http://api.github.com/repositories/123',
    'https://name@api.github.com/repositories/123', 'https://api.github.com:8443/repositories/123',
    '/users/group', '/repositories/123?view=full', '/repos/group/renamed#section',
  ]) {
    const { check, calls } = fixture([moved(location)]);
    assert.deepEqual(await check('group/original'), { exists: true, renamed: true, newName: null });
    assert.equal(calls.length, 1);
  }
});

test('a second redirect and invalid rename metadata produce no fix suggestion', async () => {
  for (const follow of [moved('/repos/group/new-name'), Response.json({ full_name: 'not a repository name' })]) {
    const { check, calls } = fixture([moved('/repositories/123'), follow]);
    assert.deepEqual(await check('group/original'), { exists: true, renamed: true, newName: null });
    assert.equal(calls.length, 2);
  }
});

test('rate limits, permission errors and server failures never count as verified', async () => {
  for (const status of [403, 429, 503]) {
    const { check } = fixture([new Response(null, { status })]);
    await assert.rejects(check('group/original'), new RegExp('GitHub API returned ' + status));
  }
});

function cliFixture(t, entries) {
  const root = mkdtempSync(join(tmpdir(), 'collection-verify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  mkdirSync(join(scripts, 'lib'), { recursive: true });
  for (const name of ['verify-collection.mjs', 'load-collection.mjs', 'lib/collection-store.mjs', 'lib/collection-connection.mjs', 'lib/collection-verifier.mjs']) {
    cpSync(new URL('../' + name, import.meta.url), join(scripts, name));
  }
  mkdirSync(join(root, 'ops'));
  symlinkSync(new URL('../../ops/collection-sync', import.meta.url), join(root, 'ops', 'collection-sync'), 'dir');
  mkdirSync(join(root, 'packages', 'types', 'src'), { recursive: true });
  cpSync(new URL('../../packages/types/src/database-url.ts', import.meta.url), join(root, 'packages', 'types', 'src', 'database-url.ts'));
  mkdirSync(join(root, 'configs', 'collections'), { recursive: true });
  entries.forEach(([file, items], index) => writeFileSync(join(root, 'configs', 'collections', file),
    `id: ${index + 1}\nname: example\nitems:\n` + items.map(name => '  - ' + name + '\n').join('')));
  return (stub, args = [], input = '', entrypoint = 'verify-collection.mjs') => spawnSync(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(stub), join(scripts, entrypoint), ...args,
  ], { input, encoding: 'utf8', env: {} });
}

test('the CLI validates the entire configuration before issuing its first request', t => {
  const run = cliFixture(t, [['1.edited.yml', ['group/valid']], ['2.existing.yml', ['invalid']]]);
  const result = run('globalThis.fetch=()=>process.exit(42)', ['--changed-files'], 'configs/collections/1.edited.yml\0');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid repository list/);
});

test('change runs check edited files and full runs check every reference', t => {
  const run = cliFixture(t, [['1.one.yml', ['group/one']], ['2.two.yml', ['group/two']]]);
  const stub = 'globalThis.fetch = async url => {console.log("LOOKUP", url); return new Response()}';
  const changed = run(stub, ['--changed-files'], 'configs/collections/2.two.yml\0configs/collections/deleted.yml\0');
  assert.equal(changed.status, 0);
  assert.match(changed.stdout, /LOOKUP https:\/\/api\.github\.com\/repos\/group\/two/);
  assert.doesNotMatch(changed.stdout, /LOOKUP .*\/group\/one/);
  const full = run(stub);
  assert.equal(full.status, 0);
  assert.equal(full.stdout.match(/LOOKUP /g)?.length, 2);
});

test('the sync command rejects an empty membership before connecting to the database', t => {
  const run = cliFixture(t, [['1.empty.yml', []]]);
  const result = run('globalThis.fetch=()=>process.exit(42)', ['1'], '', 'load-collection.mjs');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid repository list/);
  assert.doesNotMatch(result.stdout, /Before|Removed/);
});
