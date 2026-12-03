import {grant} from '../helpers/operator-grants';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {AddressInfo} from 'node:net';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {bootstrapTestDatabase, releaseTestDatabase, TiDBDatabase} from '../helpers/db';
import {audience, issuer, secret, signed} from '../helpers/auth0-token';
import {ResultSetHeader} from 'mysql2/promise';
import {bootstrapTestRedis, releaseTestRedis} from '../helpers/redis';

type Rotation = 'current-only' | 'overlap' | 'expired';
const token = 'synthetic-local-operations-token-32-characters';
const previous = 'synthetic-previous-operations-token-32-characters';

const schemaToken = 'synthetic-local-schema-reader-32-characters';

async function withRunningAPI(mode: Rotation, check: (base: string, db: TiDBDatabase) => Promise<void>, suppressedAccounts = '') {
  const db = await bootstrapTestDatabase();
  const redis = await bootstrapTestRedis();
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = (reservation.address() as AddressInfo).port;
  await new Promise<void>((done, reject) => reservation.close(error => error ? reject(error) : done()));
  const grants = [grant(token, 'metrics:read', 'monitor'), grant(schemaToken, 'schema:read', 'docs')];
  if (mode !== 'current-only') {
    grants.push(grant(previous, 'metrics:read', 'monitor', new Date(Date.now() + (mode === 'overlap' ? 60000 : -1000)).toISOString()));
  }
  const rotation = mode === 'current-only' ? {} : {OPERATIONS_TOKEN_PREVIOUS: previous,
    OPERATIONS_TOKEN_PREVIOUS_EXPIRES_AT: new Date(Date.now() + (mode === 'overlap' ? 60000 : -1000)).toISOString()};
  const child = spawn(process.execPath, [require.resolve('fastify-cli/cli.js'), 'start', '--options',
    '-a', '127.0.0.1', '-p', String(port), '-L', 'dist/logger.js', '-l', 'info', 'dist/app.js'], {
    cwd: resolve(__dirname, '../..'),
    env: {PATH: process.env.PATH, NODE_ENV: 'test', CONFIGS_PATH: resolve(__dirname, '../../../../configs'),
      DATABASE_URL: db.url(), PLAYGROUND_DATABASE_URL: db.analyticsUrl(), REDIS_URL: redis.url(),
      GITHUB_ACCESS_TOKENS: '', OPENAI_API_KEY: 'synthetic-test-key', AUTH0_SECRET: secret,
      AUTH0_AUDIENCE: audience, AUTH0_DOMAIN: issuer,
      SUPPRESSED_GITHUB_ACCOUNTS: suppressedAccounts, OPERATIONS_TOKEN: token,
      OPERATIONS_GRANTS: JSON.stringify(grants), ...rotation},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream!.on('data', chunk => {output = (output + chunk).slice(-8000);});
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`API exited before readiness: ${output}`);
      try {ready = (await fetch(base + '/healthy', {signal: AbortSignal.timeout(1000)})).status === 200;} catch {}
      if (ready) break;
      await delay(100);
    }
    if (!ready) throw new Error(`API readiness deadline exceeded: ${output}`);
    await check(base, db);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const forced = setTimeout(() => child.kill('SIGKILL'), 5000);
    const [exitCode] = await exited;
    clearTimeout(forced);
    await releaseTestRedis();
    await releaseTestDatabase();
    if (ready) expect(exitCode).toBe(0);
  }
}

test.each(['current-only', 'overlap', 'expired'] as const)('the production CLI boots with protected operations %s', async mode => {
  await withRunningAPI(mode, async base => {
    for (const path of ['/metrics', '/docs/json']) {
      expect((await fetch(base + path)).status).toBe(401);
      const authorized = path === '/metrics' ? token : schemaToken;
      const other = path === '/metrics' ? schemaToken : token;
      expect((await fetch(base + path, {headers: {authorization: `Bearer ${authorized}`}})).status).toBe(200);
      expect((await fetch(base + path, {headers: {authorization: `Bearer ${other}`}})).status).toBe(401);
      const old = await fetch(base + path, {headers: {authorization: `Bearer ${previous}`}});
      expect(old.status).toBe(path === '/metrics' && mode === 'overlap' ? 200 : 401);
      expect(old.headers.get('cache-control')).toBe('no-store');
    }
    expect((await fetch(base + '/explorer/answer', {method: 'POST'})).status).toBe(401);
    const missing = await fetch(base + '/security-test-not-found');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('x-ratelimit-limit')).toBe('600');
    expect(missing.headers.get('x-request-id')).toBeTruthy();
  });
});

test('product routes observe suspension on the next request and keep operator and curation access separate', async () => {
  await withRunningAPI('current-only', async (base, db) => {
    const connection = await db.createConnection();
    const headersFor = (providerId: string) => ({
      authorization: 'Bearer ' + signed({sub: 'github|' + providerId, aud: audience, iss: issuer,
        exp: Math.floor(Date.now() / 1000) + 300}),
      'content-type': 'application/json',
    });
    const providerId = '900000014';
    const headers = headersFor(providerId);
    const readProfile = () => fetch(base + '/user', {headers});
    const updateEmail = (enable: boolean) => fetch(base + '/user/email-updates',
      {method: 'PUT', headers, body: JSON.stringify({enable})});
    const runQuery = (auth = headers) => fetch(base + '/q/playground',
      {method: 'POST', headers: auth, body: JSON.stringify({sql: 'SELECT 1 AS total', type: 'repo', id: '42'})});
    const subscription = (action: 'subscribe' | 'unsubscribe') => fetch(base + '/repos/fixture/project/' + action,
      {method: 'PUT', headers: {authorization: headers.authorization}});
    const curate = () => fetch(base + '/explorer/questions/00000000-0000-4000-8000-000000000001/recommend',
      {method: 'POST', headers: {authorization: headers.authorization}});
    try {
      const [user] = await connection.execute<ResultSetHeader>(
        "INSERT INTO sys_users(name,email_address,role) VALUES('Fixture','fixture@example.test','admin')");
      await connection.execute("INSERT INTO sys_accounts(user_id,provider,provider_account_id) VALUES(?,'github',?)",
        [user.insertId, providerId]);
      await connection.execute("INSERT INTO github_repos(repo_id,repo_name,owner_id,owner_login,owner_is_org) VALUES(42,'fixture/project',14,'fixture',0)");
      expect((await readProfile()).status).toBe(200);
      expect((await updateEmail(true)).status).toBe(200);
      expect((await runQuery()).status).toBe(200);
      expect((await curate()).status).toBe(403);
      expect((await fetch(base + '/metrics', {headers})).status).toBe(401);

      await connection.execute('UPDATE sys_users SET enable=0 WHERE id=?', [user.insertId]);
      for (const response of await Promise.all([
        readProfile(), updateEmail(false), runQuery(), curate(), subscription('subscribe'),
      ])) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({message: 'Account is disabled.'});
      }
      const [settings] = await connection.execute('SELECT email_get_updates FROM sys_users WHERE id=?', [user.insertId]);
      expect(settings).toEqual([{email_get_updates: 1}]);
      const [subscriptions] = await connection.execute('SELECT repo_id FROM sys_subscribed_repos WHERE user_id=?', [user.insertId]);
      expect(subscriptions).toEqual([]);
      expect((await fetch(base + '/healthy')).status).toBe(200);

      await connection.execute('UPDATE sys_users SET enable=1 WHERE id=?', [user.insertId]);
      const restored = await readProfile();
      expect(restored.status).toBe(200);
      expect(await restored.json()).toMatchObject({id: user.insertId});
      expect((await updateEmail(false)).status).toBe(200);
      expect((await runQuery()).status).toBe(200);

      expect((await subscription('subscribe')).status).toBe(200);
      expect((await subscription('unsubscribe')).status).toBe(200);

      const unregistered = '900000015';
      expect((await runQuery(headersFor(unregistered))).status).toBe(200);
      const [bindings] = await connection.execute('SELECT user_id FROM sys_accounts WHERE provider_account_id=?', [unregistered]);
      expect(bindings).toEqual([]);
    } finally {
      await connection.end();
    }
  });
});

test('subscription changes respect the stored repository owner and preserve existing subscriptions', async () => {
  await withRunningAPI('current-only', async (base, db) => {
    const connection = await db.createConnection();
    const providerId = '900000027';
    const authorization = 'Bearer ' + signed({sub: 'github|' + providerId, aud: audience, iss: issuer,
      exp: Math.floor(Date.now() / 1000) + 300});
    const change = (repoName: string, action: 'subscribe' | 'unsubscribe') =>
      fetch(base + '/repos/' + repoName + '/' + action, {method: 'PUT', headers: {authorization}});
    try {
      const [user] = await connection.execute<ResultSetHeader>(
        "INSERT INTO sys_users(name,email_address) VALUES('Subscriber','subscriber@example.test')");
      await connection.execute("INSERT INTO sys_accounts(user_id,provider,provider_account_id) VALUES(?,'github',?)",
        [user.insertId, providerId]);
      const protectedRepos = [
        {id: 70, name: 'Removed-Fixture/old', ownerId: 9, login: 'previous'},
        {id: 71, name: 'renamed/project', ownerId: 42, login: 'renamed'},
        {id: 72, name: 'legacy/project', ownerId: 10, login: 'REMOVED-FIXTURE'},
        {id: 73, name: 'retired/project', ownerId: 11, login: 'retired', deleted: true},
      ];
      for (const repo of protectedRepos) {
        const missing = new Map<string, string>();
        for (const action of ['subscribe', 'unsubscribe'] as const) {
          const response = await change(repo.name, action);
          expect(response.status).toBe(404);
          missing.set(action, await response.text());
        }
        await connection.execute(
          'INSERT INTO github_repos(repo_id,repo_name,owner_id,owner_login,owner_is_org,is_deleted) VALUES(?,?,?,?,0,?)',
          [repo.id, repo.name, repo.ownerId, repo.login, Number(Boolean(repo.deleted))]);
        const subscribe = await change(repo.name, 'subscribe');
        expect(subscribe.status).toBe(404);
        expect(await subscribe.text()).toBe(missing.get('subscribe'));
        const rows = () => connection.execute('SELECT subscribed FROM sys_subscribed_repos WHERE user_id=? AND repo_id=?',
          [user.insertId, repo.id]).then(([result]) => result);
        expect(await rows()).toEqual([]);
        await connection.execute('INSERT INTO sys_subscribed_repos(user_id,repo_id) VALUES(?,?)', [user.insertId, repo.id]);
        const unsubscribe = await change(repo.name, 'unsubscribe');
        expect(unsubscribe.status).toBe(404);
        expect(await unsubscribe.text()).toBe(missing.get('unsubscribe'));
        expect(await rows()).toEqual([{subscribed: 1}]);
      }

      await connection.execute("INSERT INTO github_repos(repo_id,repo_name,owner_id,owner_login,owner_is_org) VALUES(42,'visible/project',12,'visible',0)");
      expect((await change('visible/project', 'subscribe')).status).toBe(200);
      expect((await change('visible/project', 'unsubscribe')).status).toBe(200);
      expect((await change('visible/project', 'unsubscribe')).status).toBe(409);
    } finally {
      await connection.end();
    }
  }, 'removed-fixture:42');
});
