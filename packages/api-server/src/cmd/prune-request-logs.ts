import {parseArgs} from 'node:util';
import {secureDatabaseURL} from '@ossinsight/types';
import {Connection, createConnection, ResultSetHeader, RowDataPacket} from 'mysql2/promise';

class ConfigurationError extends Error {}

export function readOptions(args: string[]) {
  const {values} = parseArgs({args, options: {
    table: {type: 'string'}, database: {type: 'string'}, before: {type: 'string'},
    limit: {type: 'string', default: '250'}, apply: {type: 'boolean', default: false},
  }});
  const {table, database, before} = values;
  if (table !== 'stats_api_requests' && table !== 'access_logs' && table !== 'stats_query_summary') {
    throw new ConfigurationError('Select stats_api_requests, stats_query_summary or access_logs with --table.');
  }
  if (!database || !/^[a-zA-Z0-9_]{1,64}$/.test(database)) {
    throw new ConfigurationError('Specify the expected schema with --database.');
  }
  if (!before || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(before)
    || new Date(Date.parse(before)).toJSON()?.slice(0, 10) !== before) {
    throw new ConfigurationError('Specify a valid UTC cutoff date with --before YYYY-MM-DD.');
  }
  if (!values.limit || !/^[1-9]\d{0,3}$/.test(values.limit) || Number(values.limit) > 1000) {
    throw new ConfigurationError('The batch limit must be between 1 and 1000.');
  }
  return {table, database, before, limit: Number(values.limit), apply: values.apply === true} as const;
}

export function maintenanceURL(value: string) {
  let url: URL;
  try {
    url = new URL(secureDatabaseURL(value, process.env.NODE_ENV === 'production'));
  } catch {
    throw new ConfigurationError('Set a valid REQUEST_LOG_MAINTENANCE_URL with verified TLS for remote access.');
  }
  if (!url.username || /(?:^|\.)root$/i.test(decodeURIComponent(url.username)) ||
      [...url.searchParams.keys()].some(key => key !== 'ssl')) {
    throw new ConfigurationError('Use a dedicated maintenance account. Only the ssl connection option is supported.');
  }
  return url.toString();
}

export async function prune(connection: Connection, options: ReturnType<typeof readOptions>) {
  const {table, database, before, limit, apply} = options;
  const column = {stats_api_requests: 'finished_at', access_logs: 'requested_at', stats_query_summary: 'executed_at'}[table];
  const latest = table === 'stats_api_requests' ? 'DATE_SUB(UTC_DATE(), INTERVAL 1 MONTH)' : 'UTC_DATE()';
  await connection.query("SET SESSION time_zone = '+00:00'");
  const [context] = await connection.query<RowDataPacket[]>(
    `SELECT DATABASE() AS db, CAST(? AS DATE) <= ${latest} AS allowed`, [before],
  );
  if (context[0]?.db !== database || Number(context[0]?.allowed) !== 1) {
    throw new ConfigurationError('The connected schema or the cutoff is unsuitable for this table.');
  }
  const [indexes] = await connection.query<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? ' +
    'AND column_name = ? AND seq_in_index = 1 AND is_visible = \'YES\' LIMIT 1', [table, column],
  );
  if (!indexes.length) throw new ConfigurationError('The leading timestamp index is missing or invisible.');

  const range = 'FROM ?? WHERE ?? < ? ORDER BY ?? LIMIT ?';
  const parameters = [table, column, before, column, limit];
  if (!apply) {
    const [counts] = await connection.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS candidates FROM (SELECT 1 ${range}) AS batch`, parameters,
    );
    return {table, before, limit, mode: 'preview', candidates: Number(counts[0].candidates)};
  }
  await connection.query('SET SESSION innodb_lock_wait_timeout = 5');
  // One autocommit statement per invocation, including when timestamps are duplicated.
  await connection.query('SET SESSION autocommit = 1');
  const [result] = await connection.query<ResultSetHeader>(`DELETE ${range}`, parameters);
  return {table, before, limit, mode: 'apply', deleted: result.affectedRows};
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  const connection = await createConnection(maintenanceURL(process.env.REQUEST_LOG_MAINTENANCE_URL || ''));
  try {
    console.log(JSON.stringify(await prune(connection, options)));
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    // Driver errors can include SQL and connection details. Never dump them to operations logs.
    console.error(error instanceof ConfigurationError ? error.message : 'Request-log maintenance did not complete. Preview again before retrying.');
    process.exitCode = 1;
  });
}
