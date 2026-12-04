import {createHash} from 'node:crypto';
import {Connection, createConnection, RowDataPacket} from 'mysql2/promise';
import {bootstrapTestDatabase, releaseTestDatabase} from '../helpers/db';
import {prune, readOptions} from '../../src/cmd/prune-request-logs';

let conn: Connection;
let maintenance: Connection;
let schema: string;
let user: string;
beforeAll(async () => {
  const fixture = await bootstrapTestDatabase();
  schema = fixture.database;
  conn = await createConnection(fixture.rootUrl());
  await conn.query('USE ??', [schema]);
  user = 'prune_' + createHash('sha256').update(schema).digest('hex').slice(0, 16);
  await conn.query("CREATE USER ?@'%' IDENTIFIED BY 'fixture-only'", [user]);
  for (const table of ['stats_api_requests', 'access_logs', 'stats_query_summary']) {
    await conn.query("GRANT SELECT, DELETE ON ??.?? TO ?@'%'", [schema, table, user]);
  }
  maintenance = await createConnection({host: fixture.host, port: fixture.port, database: schema, user, password: 'fixture-only'});
});
afterAll(async () => {
  await maintenance?.end();
  if (conn && user) await conn.query("DROP USER IF EXISTS ?@'%'", [user]);
  await conn?.end();
  await releaseTestDatabase();
});

function options(table: string, ...extra: string[]) {
  return readOptions(['--table', table, '--database', schema, '--before', '2020-02-01', '--limit', '2', ...extra]);
}

test.each([
  ['stats_api_requests', 'finished_at', "INSERT INTO stats_api_requests (method, finished_at) VALUES ('GET', ?)"],
  ['access_logs', 'requested_at', 'INSERT INTO access_logs (requested_at) VALUES (?)'],
  ['stats_query_summary', 'executed_at', "INSERT INTO stats_query_summary(query_name,digest_text,executed_at) VALUES ('fixture','legacy',?)"],
])('previews and prunes %s in resumable batches', async (table, stamp, insert) => {
  for (const date of ['2020-01-01', '2020-01-01', '2020-01-01', '2020-02-01', '2020-03-01']) {
    await conn.query(insert, [date]);
  }
  expect(await prune(maintenance, options(table))).toMatchObject({mode: 'preview', candidates: 2});
  for (const expected of [2, 1, 0]) {
    expect(await prune(maintenance, options(table, '--apply'))).toMatchObject({deleted: expected});
  }
  await conn.query(insert, ['2020-01-20']);
  expect(await prune(maintenance, options(table, '--apply'))).toMatchObject({deleted: 1});
  const [remaining] = await conn.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM ?? WHERE ?? IN (?, ?)', [table, stamp, '2020-02-01', '2020-03-01']);
  expect(Number(remaining[0].n)).toBe(2);
});

test('refuses a different database, an unsafe cutoff, or a missing leading index', async () => {
  await expect(prune(maintenance, {...options('access_logs'), database: 'different_schema'})).rejects.toThrow('schema or the cutoff');
  const [today] = await conn.query<RowDataPacket[]>("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS day");
  await expect(prune(maintenance, {...options('stats_api_requests'), before: today[0].day})).rejects.toThrow('schema or the cutoff');
  await conn.query('ALTER TABLE access_logs DROP INDEX index_al_on_requested_at');
  await expect(prune(maintenance, options('access_logs', '--apply'))).rejects.toThrow('leading timestamp index');
});
