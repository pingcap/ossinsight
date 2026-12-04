import Fastify from 'fastify';
import pino from 'pino';
import {createConnection, createPool, Pool, ResultSetHeader, RowDataPacket} from 'mysql2/promise';
import {TiDBPlaygroundQueryExecutor} from '../../src/core/executor/query-executor/TiDBPlaygroundQueryExecutor';
import {ExplorerService} from '../../src/plugins/services/explorer-service';
import {Question, QuestionStatus} from '../../src/plugins/services/explorer-service/types';
import {bootstrapTestDatabase, getTestDatabase, releaseTestDatabase} from '../helpers/db';

const app = Fastify();
let pool: Pool;
let analytics: Pool;
let executor: TiDBPlaygroundQueryExecutor;
beforeAll(async () => {
  const db = await bootstrapTestDatabase();
  pool = createPool(db.url());
  analytics = createPool(db.analyticsUrl());
  executor = new TiDBPlaygroundQueryExecutor(analytics, null, pino({enabled: false}));
});
afterAll(async () => {await Promise.all([pool?.end(), analytics?.end()]); await app.close(); await releaseTestDatabase();});

function explorer(bot = {questionToAnswerInNonStream: jest.fn(), questionToAnswerInStream: jest.fn()}) {
  const queue = {add: jest.fn()};
  const service = new ExplorerService(app.log, pool, bot, executor, queue as any, queue as any,
    {userMaxQuestionsOnGoing: 2, userMaxQuestionsPerHour: 20});
  return {service, bot, queue};
}

async function user(name: string) {
  const [row] = await pool.query<ResultSetHeader>('INSERT INTO sys_users (name, email_address) VALUES (?, ?)', [name, name + '@example.test']);
  return row.insertId;
}

async function setStatus(question: Question, status: QuestionStatus) {
  await pool.query('UPDATE explorer_questions SET status = ? WHERE id = UUID_TO_BIN(?)', [status, question.id]);
}

test('two API instances enforce active slots across hours and after a model quota upgrade', async () => {
  const owner = await user('active-quota');
  const other = await user('independent-quota');
  const services = [explorer().service, explorer().service];
  const attempts = await Promise.allSettled(Array.from({length: 5}, (_, i) =>
    services[i % 2].newQuestion(owner, 'Question ' + i, true)));
  const admitted = attempts.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
  expect(admitted).toHaveLength(2);
  expect(attempts.filter(r => r.status === 'rejected')).toMatchObject(Array.from({length: 3}, () => ({reason: {statusCode: 429}})));
  await pool.query('UPDATE explorer_questions SET created_at = NOW() - INTERVAL 2 HOUR WHERE user_id = ?', [owner]);
  await setStatus(admitted[0], QuestionStatus.Running);
  const db = getTestDatabase();
  const admin = await createConnection(`${db.rootUrl()}/${db.database}`);
  try {
    await admin.execute('INSERT INTO explorer_user_permissions (user_id, permission) VALUES (?, ?)', [owner, 'extended_model_quota']);
  } finally {
    await admin.end();
  }
  expect(await services[0].hasExtendedModelQuota(owner)).toBe(true);
  await expect(services[0].newQuestion(owner, 'Still full', true)).rejects.toMatchObject({statusCode: 429});
  await expect(services[1].newQuestion(other, 'Independent', true)).resolves.toMatchObject({userId: other});
  await setStatus(admitted[1], QuestionStatus.Success);
  await expect(services[0].newQuestion(owner, 'Slot available', true)).resolves.toMatchObject({status: QuestionStatus.New});
  expect(await services[0].getQuestionById(admitted[0].id)).toMatchObject({status: QuestionStatus.Running});
});

test.each([false, true])('cancellation during a model call survives detached preparation (stream=%s)', async stream => {
  const owner = await user('cancel-' + stream);
  const {service, bot, queue} = explorer();
  let release!: () => void, started!: () => void;
  const gate = new Promise<void>(resolve => {release = resolve;});
  const running = new Promise<void>(resolve => {started = resolve;});
  const answer = {querySQL: 'SELECT 1', sqlCanAnswer: true};
  bot.questionToAnswerInNonStream.mockImplementation(async () => {started(); await gate; return [answer, 'fixture'];});
  bot.questionToAnswerInStream.mockImplementation(async (_title, update) => {
    started(); await gate; await update(answer, 'sqlCanAnswer', true); return [answer, 'fixture'];
  });
  const first = await service.newQuestion(owner, 'Example', true);
  const preparing = service.prepareQuestion({...first}, stream);
  try {
    await running;
    await expect(service.prepareQuestion({...first}, stream)).rejects.toMatchObject({statusCode: 409});
    await setStatus(first, QuestionStatus.Cancel);
  } finally {release();}
  await expect(preparing).rejects.toMatchObject({statusCode: 409});
  expect(await service.getQuestionById(first.id)).toMatchObject({status: QuestionStatus.Cancel, querySQL: null});
  expect(bot.questionToAnswerInNonStream.mock.calls.length + bot.questionToAnswerInStream.mock.calls.length).toBe(1);
  expect(queue.add).not.toHaveBeenCalled();
});

test('a worker cannot start or finish cancelled work', async () => {
  const owner = await user('cancel-queued');
  const {service} = explorer();
  const question = await service.newQuestion(owner, 'Worker', true);
  await setStatus(question, QuestionStatus.Cancel);
  await expect(service.resolveQuestion({} as any, question)).rejects.toMatchObject({statusCode: 409});
  expect(await service.getQuestionById(question.id)).toMatchObject({status: QuestionStatus.Cancel});
  await setStatus(question, QuestionStatus.Running);
  const stamp = question.createdAt;
  jest.spyOn(service as any, 'executeQuery').mockImplementation(async () => {
    await setStatus(question, QuestionStatus.Cancel);
    return {executedAt: stamp, finishedAt: stamp, spent: 0, result: {rows: [], fields: []}};
  });
  await expect(service.resolveQuestion({} as any, question)).rejects.toMatchObject({statusCode: 409});
  const [rows] = await pool.query<RowDataPacket[]>('SELECT status, result FROM explorer_questions WHERE id = UUID_TO_BIN(?)', [question.id]);
  expect(rows[0]).toMatchObject({status: QuestionStatus.Cancel, result: null});
});


test('normal preparation, worker completion and an owner cache hit store the result and free slots', async () => {
  const owner = await user('ordinary-work');
  const {service, bot, queue} = explorer();
  const sql = 'SELECT COUNT(*) AS total FROM github_events';
  const answer = {querySQL: sql, sqlCanAnswer: true, chart: {chartName: 'NumberCard', value: 'total'}};
  bot.questionToAnswerInNonStream.mockResolvedValue([answer, 'fixture response']);
  const feedback = jest.spyOn(service, 'addSystemQuestionFeedback').mockResolvedValue(undefined);
  const first = await service.newQuestion(owner, 'Count events', true);
  const waiting = await service.prepareQuestion(first);
  expect(waiting.status).toBe(QuestionStatus.Waiting);
  expect(queue.add).toHaveBeenCalledTimes(1);
  await service.resolveQuestion({id: waiting.queueJobId} as any, waiting);
  const finished = await service.getQuestionByIdOrError(waiting.id);
  expect(finished).toMatchObject({status: QuestionStatus.Success, hitCache: false});
  expect(finished.result?.rows).toHaveLength(1);
  const next = await service.newQuestion(owner, 'Same query, new question', true);
  await service.prepareQuestion(next);
  expect(await service.getQuestionByIdOrError(next.id)).toMatchObject({
    status: QuestionStatus.Success, hitCache: true, result: finished.result,
  });
  expect(queue.add).toHaveBeenCalledTimes(1);
  feedback.mockRestore();
});
