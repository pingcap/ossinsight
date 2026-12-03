import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { collectionConnectionOptions } from './collection-connection.mjs';

const requireRuntime = createRequire(new URL('../../ops/collection-sync/package.json', import.meta.url));
const { connect } = requireRuntime('@tidbcloud/serverless');
const fixture = 'mysql://publisher:example@cluster.example.test/gharchive_dev';

test('the pinned driver uses HTTPS and the selected database', async () => {
  const options = collectionConnectionOptions({ DATABASE_URL: fixture });
  assert.deepEqual(JSON.parse(new URL(options.url).searchParams.get('ssl')), {
    rejectUnauthorized: true, verifyIdentity: true,
  });
  const db = connect({
    ...options,
    fetch: async (url, request) => {
      assert.equal(url, 'https://http-cluster.example.test/v1beta/sql');
      assert.equal(request.headers['TiDB-Database'], 'gharchive_dev');
      return new Response(JSON.stringify({ rows: [], types: [] }), {
        headers: { 'TiDB-Session': 'local-test' },
      });
    },
  });
  assert.deepEqual(await db.execute('SELECT 1'), []);
});

test('an explicit target must agree with the connection URL', () => {
  assert.equal(collectionConnectionOptions({
    DATABASE_URL: fixture.replace('/gharchive_dev', '/collections'),
    OSSINSIGHT_DATABASE: 'collections',
  }).database, 'collections');
  assert.throws(() => collectionConnectionOptions({ DATABASE_URL: fixture, OSSINSIGHT_DATABASE: 'other' }), /match/);
});

test('publisher credentials and TLS settings are checked before connecting', () => {
  for (const env of [
    {},
    { DATABASE_URL: fixture.replace('publisher:', 'root:') },
    { DATABASE_URL: fixture.replace(':example@', '@') },
    { DATABASE_URL: fixture + '?ssl=false' },
    { DATABASE_URL: fixture, NODE_TLS_REJECT_UNAUTHORIZED: '0' },
  ]) {
    assert.throws(() => collectionConnectionOptions(env), error => !error.message.includes('example@'));
  }
});
