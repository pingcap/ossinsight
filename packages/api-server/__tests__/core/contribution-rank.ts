import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Connection, createConnection, RowDataPacket} from 'mysql2/promise';
import {bootstrapTestDatabase, releaseTestDatabase} from '../helpers/db';

let db: Connection;

beforeAll(async () => {
  const fixture = await bootstrapTestDatabase();
  const events = [
    ['returning', 'PushEvent', 2], ['returning', 'PushEvent', 2], ['returning', 'PushEvent', 1],
    ['returning', 'WatchEvent', 2], ['newcomer', 'WatchEvent', 2], ['newcomer', 'PushEvent', 1],
    ['newcomer', 'PushEvent', 1], ['past-only', 'PushEvent', 2],
  ];
  const setup = await createConnection(`${fixture.rootUrl()}/${fixture.database}`);
  try {
    for (const [i, [actor, type, months]] of events.entries()) {
      await setup.query(
        `INSERT INTO github_events (id, repo_id, type, actor_login, created_at, event_day, event_month, event_year)
         SELECT ?, 41986369, ?, ?, day, day, DATE_FORMAT(day, '%Y-%m-01'), YEAR(day)
         FROM (SELECT DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL ? MONTH), '%Y-%m-15') AS day) AS fixture`,
        [i + 1, type, actor, months],
      );
    }
  } finally {
    await setup.end();
  }
  db = await fixture.createConnection();
});

afterAll(async () => {
  await db?.end();
  await releaseTestDatabase();
});

test.each(['configs/queries', 'apps/web/lib/data-service/endpoints'])(
  '%s compares push counts against the prior month, including a zero baseline',
  async (catalog) => {
    const path = resolve(__dirname, '../../../..', catalog, 'analyze-people-code-contribution-rank/template.sql');
    const [rows] = await db.query<RowDataPacket[]>(await readFile(path, 'utf8'));
    expect(rows.map(row => [row.actor_login, row.last_month_events, row.last_2nd_month_events, row.changes])).toEqual([
      ['newcomer', 2, 0, 2],
      ['returning', 1, 2, -1],
    ]);
  },
);
