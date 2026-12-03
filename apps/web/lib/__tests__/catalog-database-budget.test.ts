import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {executeRows} from '../data-service/query';

const fixtureURL = 'mysql://fixture:fixture@database.example.test/catalog';
const original = process.env.DATABASE_URL;
const originalFetch = global.fetch;
beforeEach(() => {process.env.DATABASE_URL = fixtureURL;});
afterEach(() => {
  if (original === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = original;
  global.fetch = originalFetch;
  jest.useRealTimers();
});

function gateway(budget: number) {
  const calls: {sql: string; session: string; signal?: AbortSignal | null}[] = [];
  let serial = 0;
  const transport = jest.fn(async (_input: unknown, init?: RequestInit) => {
    const session = new Headers(init?.headers).get('TiDB-Session') || '';
    const sql = JSON.parse(String(init?.body)).query as string;
    calls.push({sql, session, signal: init?.signal});
    const field = sql.includes('@@SESSION') ? 'budget' : 'value';
    return new Response(JSON.stringify({types: [{name: field, type: 'INT', nullable: false}], rows: [[sql.includes('@@SESSION') ? budget : 7]]}),
      {headers: {'TiDB-Session': session || 'fixture-' + ++serial}});
  });
  global.fetch = transport;
  return {calls, transport};
}

test('parallel reads set and verify their own TiDB HTTP sessions before running SQL', async () => {
  const {calls} = gateway(30000);
  const results = await Promise.all([executeRows('SELECT ? AS value', [7]), executeRows('SELECT :v AS value', {v: 7})]);
  expect(results.map(r => r.rows)).toEqual([[{value: 7}], [{value: 7}]]);
  expect(calls.filter(call => call.session === '').map(call => call.sql)).toEqual(Array(2).fill('SET SESSION max_execution_time = 30000'));
  for (const session of ['fixture-1', 'fixture-2']) {
    const sequence = calls.filter(c => c.session === session);
    expect(sequence.map(c => c.sql)).toEqual(['SELECT @@SESSION.max_execution_time AS budget', 'SELECT 7 AS value']);
    expect(sequence[0].signal).toBe(sequence[1].signal);
  }
});

test('a session that fails to apply the budget never executes the requested statement', async () => {
  const {calls} = gateway(0);
  await expect(executeRows('SELECT 7 AS value')).rejects.toMatchObject({statusCode: 503});
  expect(calls.map(call => call.sql)).toEqual(['SET SESSION max_execution_time = 30000', 'SELECT @@SESSION.max_execution_time AS budget']);
});

test.each([true, false])('a disconnected request or an expired deadline aborts the in-flight HTTP call (client=%s)', async client => {
  jest.useFakeTimers();
  const controller = new AbortController();
  let started!: () => void;
  const pending = new Promise<void>(resolve => {started = resolve;});
  global.fetch = jest.fn(async (_input, init) => {
    const signal = init!.signal!;
    started();
    return await new Promise<Response>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  });
  const work = executeRows('SELECT 7 AS value', null, controller.signal);
  const check = expect(work).rejects.toThrow(client ? 'Disconnected' : 'timed out');
  await pending;
  if (client) controller.abort(new Error('Disconnected')); else jest.advanceTimersByTime(35000);
  await check;
  expect(global.fetch).toHaveBeenCalledTimes(1);
});


test('catalog optimizer hints keep the public statement deadline or shorten it', () => {
  const root = join(__dirname, '../data-service/endpoints');
  for (const file of readdirSync(root, {recursive: true}) as string[]) {
    if (!file.endsWith('template.sql')) continue;
    const sql = readFileSync(join(root, file), 'utf8');
    for (const [hint] of sql.matchAll(/\/\*\+[\s\S]*?\*\//g)) {
      if (!/max_execution_time/i.test(hint)) continue;
      const limits = [...hint.matchAll(/\bMAX_EXECUTION_TIME\s*\(\s*([0-9]+)\s*\)/gi)];
      expect(limits.length).toBe((hint.match(/max_execution_time/gi) ?? []).length);
      for (const [, raw] of limits) expect(Number(raw) > 0 && Number(raw) <= 30000).toBe(true);
    }
  }
});
