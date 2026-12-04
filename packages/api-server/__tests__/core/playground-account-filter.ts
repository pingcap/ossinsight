import Fastify from 'fastify';
import {createHash} from 'node:crypto';
import {serviceLogPrivacy} from '../../src/utils/log-privacy';
import playground from '../../src/routes/q/playground';
import {registerRequestAudit} from '../../src/utils/http/request-audit';
import {createConnection, createPool} from 'mysql2/promise';
import {TiDBPlaygroundQueryExecutor} from '../../src/core/executor/query-executor/TiDBPlaygroundQueryExecutor';
import {SqlParser} from '../../src/core/playground/playground';
import {ExplorerService} from '../../src/plugins/services/explorer-service';
import {SQLRunner} from '../../src/core/runner/sql/SQLRunner';
import {bootstrapTestDatabase, getTestDatabase, releaseTestDatabase} from '../helpers/db';
import {testLogger} from '../helpers/log';

beforeAll(bootstrapTestDatabase);
afterAll(releaseTestDatabase);

test('custom projections, joins and aggregates use visible rows in the selected scope', async () => {
  const db = getTestDatabase();
  const setup = await createConnection({uri: db.rootUrl(), database: db.database});
  try {
    await setup.query(`INSERT INTO github_users (id, login, stars_total) VALUES
      (42, 'renamed-fixture', 0), (7, 'visible', 0), (81, 'WITHDRAWN', 0)`);
    await setup.query(`INSERT INTO github_repos (repo_id, repo_name, owner_id, owner_login, owner_is_org) VALUES
      (42, 'visible/project', 7, 'visible', 0), (77, 'renamed-fixture/other', 42, 'renamed-fixture', 0)`);
    await setup.query("INSERT INTO github_repo_topics VALUES (42, 'visible-topic'), (77, 'private-topic')");
    await setup.query("INSERT INTO trending_repos (id, repo_name) VALUES (42, 'visible/project'), (77, 'renamed-fixture/other'), (80, 'WITHDRAWN/old')");
    await setup.query(`INSERT INTO github_events
      (id, repo_id, repo_name, actor_id, org_login, creator_user_id, event_day, event_month, event_year) VALUES
      (1, 42, 'visible/project', 7, '', 0, '2024-01-01', '2024-01-01', 2024),
      (2, 42, 'visible/project', 42, '', 0, '2024-01-01', '2024-01-01', 2024),
      (3, 42, 'visible/project', 7, 'WITHDRAWN', 0, '2024-01-01', '2024-01-01', 2024),
      (4, 42, 'visible/project', 7, '', 42, '2024-01-01', '2024-01-01', 2024),
      (5, 77, 'historic/project', 7, '', 0, '2024-01-01', '2024-01-01', 2024)`);
  } finally {
    await setup.end();
  }

  const pool = createPool(db.analyticsUrl());
  const original = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  try {
    process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'withdrawn:42';
    const executor = new TiDBPlaygroundQueryExecutor(pool, null, testLogger);
    const runner = new SQLRunner(executor);
    const [totals] = await executor.execute<any[]>('explorer-sql', 'SELECT COUNT(*) AS total FROM github_events');
    expect(Number(totals[0].total)).toBe(1);
    const explorer = new ExplorerService(testLogger, pool, {} as any, executor, {} as any, {} as any);
    const plan = await explorer.getSQLExecutionPlan('SELECT login FROM github_users');
    expect(plan.length).toBeGreaterThan(0);
    for (const step of plan) expect(Object.keys(step)).toEqual(['task']);
    expect(JSON.stringify(plan)).not.toContain('withdrawn');
    const run = async (input: string, id = '42') => {
      const sql = new SqlParser('repo', id, input).sqlify();
      const result = await runner.run(sql);
      expect(result.sql).toBe(sql);
      for (const field of result.fields) expect(['ids', 'logins']).not.toContain(field.name);
      return result.data;
    };
    expect(await run('SELECT github_users.login AS handle FROM github_users')).toEqual([{handle: 'visible'}]);
    const profileQuery = new SqlParser('repo', '42', 'SELECT github_users.* FROM github_users').sqlify();
    const profile = await runner.run(profileQuery);
    expect(profile.fields.map(field => field.name)).toEqual([
      'id', 'login', 'type', 'name', 'organization', 'country_code', 'followers', 'followings', 'created_at', 'updated_at',
    ]);
    expect(profile.data).toEqual([expect.objectContaining({login: 'visible'})]);
    expect(await run('SELECT login FROM explorer_public_github_users')).toEqual([{login: 'visible'}]);
    expect(await run('WITH activity AS (SELECT actor_id FROM github_events) SELECT COUNT(*) AS activity_count FROM activity'))
      .toEqual([{activity_count: 1}]);
    expect(await run('SELECT COUNT(*) AS activity_count FROM github_events', '77')).toEqual([{activity_count: 0}]);
    expect(await run('SELECT t.topic FROM github_repo_topics AS t JOIN github_repos AS r ON r.repo_id = t.repo_id'))
      .toEqual([{topic: 'visible-topic'}]);
    expect(await run('SELECT id, repo_name FROM trending_repos')).toEqual([{id: 42, repo_name: 'visible/project'}]);
    const rows = await run('SELECT repo_name FROM github_repos UNION ALL SELECT repo_name FROM trending_repos');
    expect(rows).toEqual([{repo_name: 'visible/project'}, {repo_name: 'visible/project'}]);
    expect(await run('WITH ossinsight_visible_github_users AS (SELECT login FROM github_users) SELECT login FROM ossinsight_visible_github_users'))
      .toEqual([{login: 'visible'}]);
    expect(await run("SELECT '?' AS punctuation")).toEqual([{punctuation: '?'}]);

    const events: Array<Record<string, any>> = [];
    const app = Fastify({logger: {redact: serviceLogPrivacy.redact, stream: {
      write: (line: string) => {events.push(JSON.parse(line));},
    }}});
    try {
      app.decorate('authenticate', async request => {request.securityActor = 'auth0:github|7';});
      app.decorate('sqlRunner', runner);
      registerRequestAudit(app);
      await app.register(playground, {prefix: '/q/playground'});
      const statement = "WITH activity AS (SELECT actor_id FROM github_events WHERE org_login != 'fixture-private-marker') " +
        'SELECT COUNT(*) AS total FROM activity';
      const response = await app.inject({method: 'POST', url: '/q/playground',
        payload: {type: 'repo', id: '42', sql: statement}});
      expect(response.statusCode).toBe(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json().data).toEqual([{total: 1}]);
      expect(response.body).not.toMatch(/withdrawn|ossinsight_visible_/i);
      const audit = events.filter(record => record.event === 'playground_sql');
      expect(audit.map(record => record.outcome)).toEqual(['started', 'completed']);
      for (const record of audit) {
        expect(record).toMatchObject({
          requestId: response.headers['x-request-id'], actor: 'auth0:github|7', scopeType: 'repo', scopeId: '42',
          statementSha256: createHash('sha256').update(statement).digest('hex'), tables: ['github_events'],
        });
      }
      expect(audit[1]).toMatchObject({rowCount: 1, durationMs: expect.any(Number)});
      expect(JSON.stringify(audit)).not.toMatch(/fixture-private-marker|WITH activity|withdrawn|renamed-fixture/i);
    } finally {
      await app.close();
    }
  } finally {
    if (original === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
    else process.env.SUPPRESSED_GITHUB_ACCOUNTS = original;
    await pool.end();
  }
});
