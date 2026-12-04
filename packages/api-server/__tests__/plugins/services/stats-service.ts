import Fastify from 'fastify';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createPool, RowDataPacket} from "mysql2/promise";
import { bootstrapTestDatabase, getTestDatabase, releaseTestDatabase } from '../../helpers/db';
import { StatsService } from '../../../src/plugins/services/stats-service';
import { testLogger } from '../../helpers/log';
import queryRoute from '../../../src/routes/q';

beforeAll(bootstrapTestDatabase);
afterAll(releaseTestDatabase);

test('records catalog metadata and withholds historical SQL in both query catalogs', async () => {
  const pool = createPool({uri: getTestDatabase().url(), timezone: 'Z', connectionLimit: 1});
  const statsService = new StatsService(pool, testLogger);
  const app = Fastify();
  let refresh = true;
  try {
    await pool.query("SET SESSION time_zone = '+00:00'");
    const [[clock]] = await pool.query<RowDataPacket[]>('SELECT UTC_TIMESTAMP() - INTERVAL 10 MINUTE AS fixture_time');
    const query = async () => ({sql: "SELECT 'private-fixture'", requestedAt: clock.fixture_time, refresh});
    app.decorate('queryRunner', {query} as any);
    app.decorate('statsService', statsService);
    await app.register(queryRoute, {prefix: '/q'});
    expect((await app.inject('/q/fixture?value=private-fixture')).statusCode).toBe(200);
    refresh = false;
    expect((await app.inject('/q/fixture')).statusCode).toBe(200);
    const [[pending]] = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS count FROM stats_query_summary');
    expect(pending.count).toBe(0);
    await statsService.flush();
    const [stored] = await pool.query<RowDataPacket[]>('SELECT query_name, digest_text FROM stats_query_summary');
    expect(stored).toEqual([{query_name: 'fixture', digest_text: ''}]);
    await pool.query("INSERT INTO stats_query_summary (query_name, digest_text, executed_at) VALUES ('legacy', 'private-history', UTC_TIMESTAMP() - INTERVAL 5 MINUTE)");
    const root = resolve(__dirname, '../../../../..');
    for (const catalog of ['configs/queries', 'apps/web/lib/data-service/endpoints']) {
      for (const name of ['stats-query-records', 'stats-query-records-latest']) {
        const sql = await readFile(resolve(root, catalog, name, 'template.sql'), 'utf8');
        const [history] = await pool.query<RowDataPacket[]>(sql.replaceAll('1663636555', 'UNIX_TIMESTAMP() - 3600'));
        expect(history).toHaveLength(2);
        expect(history.every(row => row.digest_text === '')).toBe(true);
        expect(history.some(row => row.query_name === 'legacy')).toBe(true);
      }
    }
  } finally {
    await app.close();
    await statsService.destroy();
    await pool.end();
  }
});
