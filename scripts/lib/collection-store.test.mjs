import test from 'node:test';
import assert from 'node:assert/strict';
import {collectionStore, parseCollectionYaml, validateCollection} from './collection-store.mjs';

test('all import writes separate SQL from quote, backslash and Unicode data', async () => {
  const calls = [];
  const store = collectionStore({execute: async (sql, args) => { calls.push({sql, args}); return []; }});
  const hostile = "quote\\' OR 1=1 -- ? :id 中文";
  await store.create(1, hostile);
  await store.remove(1, hostile);
  await store.lookup(hostile);
  await store.add(1, hostile, '123');
  for (const {sql, args} of calls) {
    assert.equal(sql.includes(hostile), false);
    const encoded = args.find(value => typeof value === 'string');
    assert.match(encoded, /^[0-9a-f]+$/);
    assert.equal(Buffer.from(encoded, 'hex').toString('utf8'), hostile);
    assert.ok(sql.includes('CONVERT(UNHEX(?) USING utf8mb4)'));
  }
});

test('malformed numeric IDs cannot reach any database operation', () => {
  const store = collectionStore({execute: () => assert.fail('must not query')});
  for (const value of ['1 OR 1=1', '1e3', -1, 1.5, {}, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => store.get(value));
    assert.throws(() => store.add(1, 'owner/repo', value));
  }
});

test('collection metadata is bounded and matches the selected file', () => {
  assert.doesNotThrow(() => validateCollection({id: 1, name: "O'Reilly tools", items: ['pingcap/.github']}, '1'));
  for (const items of [['a/..'], ['a/b/c'], ['a/repo\nforged-log'], ['a/' + 'x'.repeat(101)], [{}]]) {
    assert.throws(() => validateCollection({id: 1, name: 'test', items}, '1'));
  }
  assert.throws(() => validateCollection({id: 2, name: 'test', items: []}, '1'));
});

test('new collections start private independently of the database default', async () => {
  const calls = [];
  const store = collectionStore({execute: async (sql, args) => { calls.push({sql, args}); return []; }});
  await store.create(41, 'New collection');
  assert.match(calls[0].sql, /INSERT INTO collections \(id, name, public\) VALUES \(\?, CONVERT\(UNHEX\(\?\) USING utf8mb4\), 0\)/);
  assert.equal(calls[0].args[0], 41);
});

test('block and flow YAML produce the same repository membership', () => {
  const expected = { id: 1, name: 'Tools: a collection', items: ['example/tools', 'example/data'] };
  const header = 'id: 1\nname: "Tools: a collection"\n';
  for (const list of [
    'items: # repositories\n  - "example/tools" # maintained\n  - example/data',
    '"items": ["example/tools", example/data]',
  ]) {
    assert.deepEqual(parseCollectionYaml(header + list, '1'), expected);
  }
});

test('a sync requires a complete, nonempty collection matching its filename', () => {
  const header = 'id: 1\nname: Tools\n';
  for (const list of ['', 'other: [example/tools]', 'items:', 'items: []', 'items: example/tools',
    'items: { owner: example }', 'items: [example/tools', 'items: [example/tools]\nitems: []',
    'items: [example/tools]\n---\nitems: []']) {
    assert.throws(() => parseCollectionYaml(header + list, '1'));
  }
  assert.throws(() => parseCollectionYaml(header + 'items: [example/tools]', '2'));
});
