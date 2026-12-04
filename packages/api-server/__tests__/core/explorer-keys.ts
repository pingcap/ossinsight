import {createHash, randomUUID} from 'node:crypto';
import {DateTime} from 'luxon';
import {createPool, Pool} from 'mysql2/promise';
import pino from 'pino';
import {ExplorerService} from '../../src/plugins/services/explorer-service';
import {QuestionStatus} from '../../src/plugins/services/explorer-service/types';
import {bootstrapTestDatabase, getTestDatabase, releaseTestDatabase} from '../helpers/db';

let pool: Pool;
let service: ExplorerService;
const title = 'Monthly café activity';
const sql = "SELECT 'café  report'";

beforeAll(async () => {
  await bootstrapTestDatabase();
  pool = createPool(getTestDatabase().url());
  service = new ExplorerService(pino({enabled: false}), pool as any, {} as any, {} as any, {} as any, {} as any);
});
afterAll(async () => {
  await pool?.end();
  await releaseTestDatabase();
});

test('new keys hash UTF-8 and keep question and SQL namespaces separate', () => {
  const key = service['getQueryHash'](sql);
  expect(key).toBe(createHash('sha256').update('explorer:sql:v3\0' + sql, 'utf8').digest('hex'));
  expect(key).not.toBe(service['getQueryHash'](sql.replace('  ', ' ')));
  expect(key).not.toBe(service['getQuestionHash'](sql));
  expect(service['getQuestionHash']('東京')).not.toBe(service['getQuestionHash']('大阪'));
});

test.each([undefined, 'account-policy-A'])('profile projection also protects stored answers with account policy %s', async version => {
  const reader = new ExplorerService(pino({enabled: false}), pool, {} as any,
    {accountPolicyVersion: version} as any, {} as any, {} as any);
  const user = 38;
  for (const [statement, readable] of [
    ['SELECT COUNT(*) FROM github_events', true],
    ['WITH profiles AS (SELECT login FROM github_users) SELECT login FROM profiles', false],
    ['SELECT login FROM explorer_public_github_users', false],
    ['SELECT * FROM retired_reports', false],
  ] as const) {
    const id = randomUUID();
    const titleKey = reader['getQuestionHash'](id);
    const oldHash = createHash('sha256').update('explorer:sql:v2\0');
    if (version) oldHash.update('account-visibility\0').update(version).update('\0');
    const previousKey = oldHash.update(statement).digest('hex');
    await pool.execute(`INSERT INTO explorer_questions
      (id,hash,user_id,status,title,query_sql,query_hash,result,recommended,executed_at,finished_at)
      VALUES (UUID_TO_BIN(?),?,?,'success',?,?,?,?,1,NOW(),NOW())`,
      [id, titleKey, user, id, statement, previousKey, JSON.stringify({fields: [], rows: [{total: 7}]})]);
    const byId = await reader.getQuestionById(id);
    const byTitle = await reader.getLatestQuestionByHash(titleKey, 60, user);
    expect(byId?.id ?? null).toBe(readable ? id : null);
    expect(byTitle?.id ?? null).toBe(readable ? id : null);
    expect(await reader.getCachedSQLResult(previousKey, statement, user, 60)).toBeNull();
    if (statement.startsWith('WITH profiles')) {
      await pool.execute("UPDATE explorer_questions SET status = 'running', answer_summary = ? WHERE id = UUID_TO_BIN(?)",
        [JSON.stringify({text: 'Earlier summary'}), id]);
      const now = DateTime.utc();
      await reader['saveQuestionResult'](id, statement, {result: {fields: [], rows: [{login: 'public-fixture'}]},
        executedAt: now, finishedAt: now, spent: 0});
      expect(await reader.getQuestionById(id)).toMatchObject({result: {rows: [{login: 'public-fixture'}]}, answerSummary: null});
      expect((await reader.getCachedSQLResult(reader['getQueryHash'](statement), statement, user, 60))?.result.rows)
        .toEqual([{login: 'public-fixture'}]);
    }
  }
});

test('cache hits require the original SQL and the same user', async () => {
  const key = service['getQueryHash'](sql);
  await pool.execute(`INSERT INTO explorer_questions
    (id,hash,user_id,status,title,query_sql,query_hash,result,spent,executed_at,finished_at)
    VALUES (UUID_TO_BIN(?),?,?,'success',?,?,?, ?,1,NOW(),NOW())`,
    [randomUUID(), service['getQuestionHash'](title), 31, title, sql, key, JSON.stringify({fields: [], rows: [['fixture']]})]);
  expect(await service.getCachedSQLResult(key, sql, 31, 60)).toMatchObject({result: {rows: [['fixture']]}, spent: 1});
  expect(await service.getCachedSQLResult(key, sql, 32, 60)).toBeNull();
  expect(await service.getCachedSQLResult(key, sql.replace('  ', ' '), 31, 60)).toBeNull();
  expect(await service.getCachedSQLResult(key, sql + ' ', 31, 60)).toBeNull();
});

test('queue preparation leaves the execution stamp for the worker that produces the result', async () => {
  const id = randomUUID(), statement = 'SELECT login FROM github_users';
  await pool.execute(`INSERT INTO explorer_questions (id,hash,user_id,status,title)
    VALUES (UUID_TO_BIN(?),?,38,'sql_validating',?)`, [id, service['getQuestionHash'](id), id]);
  const question = await service.getQuestionByIdOrError(id);
  await service['updateQuestion']({...question, status: QuestionStatus.Waiting, querySQL: statement,
    queryHash: service['getQueryHash'](statement)}, QuestionStatus.SQLValidating);
  const queued = await service.getQuestionByIdOrError(id);
  expect(queued.queryHash).toBeNull();
  expect(queued.status).toBe(QuestionStatus.Waiting);
});

test('publication selects only earlier records for the same normalized title', async () => {
  const current = {title, hash: service['getQuestionHash'](title)};
  const previousKey = createHash('sha256').update(title, 'latin1').digest('hex');
  const previousId = randomUUID();
  for (const [id, hash, oldTitle, published] of [
    [previousId, previousKey, 'Monthly  café activity', 1],
    [randomUUID(), previousKey, 'Unrelated report', 1],
    [randomUUID(), current.hash, title, 0],
  ]) {
    await pool.execute(`INSERT INTO explorer_questions (id,hash,title,user_id,status,recommended)
      VALUES (UUID_TO_BIN(?),?,?,31,'success',?)`, [id, hash, oldTitle, published]);
  }
  const connection = await pool.getConnection();
  try {
    expect(await service['getRecommendedIdsForTitle'](connection, current as any)).toEqual([previousId]);
  } finally {connection.release();}
});

test('saving suggestions retains historical keys for exact titles and derives keys for new entries', async () => {
  const historicalKey = 'legacy-opaque-fixture';
  const item = {title, hash: historicalKey, createdAt: DateTime.utc(), questionId: null, aiGenerated: true};
  await pool.execute('INSERT INTO explorer_recommend_questions(hash,title,ai_generated) VALUES (?,?,0)', [historicalKey, title]);
  const otherTitle = 'Monthly  café activity';
  for (let i = 0; i < 2; i++) {
    await service.saveRecommendQuestions([item, {...item, title: otherTitle, aiGenerated: false}]);
  }
  const [rows] = await pool.query('SELECT hash,title,ai_generated FROM explorer_recommend_questions WHERE title IN (?)', [[title, otherTitle]]);
  expect(rows).toHaveLength(2);
  expect(rows).toEqual(expect.arrayContaining([
    {hash: historicalKey, title, ai_generated: 1},
    {hash: service['getQuestionHash'](otherTitle), title: otherTitle, ai_generated: 0},
  ]));
});

test('stored and cached answers require the policy that produced them', async () => {
  const scoped = (version: string) => new ExplorerService(pino({enabled: false}), pool, {} as any,
    {accountPolicyVersion: version} as any, {} as any, {} as any);
  const active = scoped('policy-A'), changed = scoped('policy-B');
  const statement = 'SELECT COUNT(*) FROM github_events';
  const id = randomUUID(), user = 32, titleKey = active['getQuestionHash']('event activity fixture');
  const previousKey = service['getQueryHash'](statement);
  const currentKey = active['getQueryHash'](statement);
  await pool.execute(`INSERT INTO explorer_questions
    (id,hash,user_id,status,title,query_sql,query_hash,result,recommended,executed_at,finished_at)
    VALUES (UUID_TO_BIN(?),?,?,'success','event activity fixture',?,?,?,1,NOW(),NOW())`,
    [id, titleKey, user, statement, previousKey, JSON.stringify({fields: [], rows: [{total: 7}]})]);
  expect(await active.getQuestionById(id)).toBeNull();
  expect(await active.getLatestQuestionByHash(titleKey, 60, user)).toBeNull();
  expect(await active.getCachedSQLResult(previousKey, statement, user, 60)).toBeNull();
  await pool.execute("UPDATE explorer_questions SET status = 'running' WHERE id = UUID_TO_BIN(?)", [id]);
  const now = DateTime.utc();
  await active['saveQuestionResult'](id, statement, {result: {fields: [], rows: [{total: 1}]}, executedAt: now, finishedAt: now, spent: 0});
  expect((await active.getQuestionById(id))?.result?.rows).toEqual([{total: 1}]);
  expect((await active.getCachedSQLResult(currentKey, statement, user, 60))?.result.rows).toEqual([{total: 1}]);
  expect(await changed.getQuestionById(id)).toBeNull();
  expect(await changed.getLatestQuestionByHash(titleKey, 60, user)).toBeNull();
});
