import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

test('the CLI validates the entire configuration before issuing its first request', t => {
  const root = mkdtempSync(join(tmpdir(), 'collection-verify-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  mkdirSync(join(scripts, 'lib'), { recursive: true });
  for (const name of ['verify-collection.mjs', 'lib/collection-store.mjs', 'lib/collection-verifier.mjs']) {
    cpSync(new URL('../' + name, import.meta.url), join(scripts, name));
  }
  mkdirSync(join(root, 'configs', 'collections'), { recursive: true });
  writeFileSync(join(root, 'configs', 'collections', 'fixture.yml'),
    'id: 1\nname: example\nitems:\n  - group/valid\n  - invalid\n');
  const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,globalThis.fetch=()=>process.exit(42)',
    join(scripts, 'verify-collection.mjs')], { encoding: 'utf8', env: {} });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /invalid repo name format/);
});
