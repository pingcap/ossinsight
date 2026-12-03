import type { ExecuteArgs, FullResult } from '@tidbcloud/serverless';
import { APIError, BIG_NUMBER_TYPES } from './executor/utils';
import { createTiDBConnection } from './connection';

export type QueryRows = Record<string, any>[];

export async function executeSQL(
  statement: string,
  args: ExecuteArgs = null,
  signal?: AbortSignal,
) {
  const deadline = new AbortController();
  const abort = () => deadline.abort(signal?.reason);
  signal?.addEventListener('abort', abort, {once: true});
  if (signal?.aborted) abort();
  const timer = setTimeout(() => deadline.abort(new APIError('Database request timed out.', 504)), 35_000);
  try {
    deadline.signal.throwIfAborted();
    // This driver stores the TiDB-Session from each HTTP response on the connection.
    // Keep setup, verification and the statement on the same request-local connection.
    const tidb = createTiDBConnection(deadline.signal);
    await tidb.execute('SET SESSION max_execution_time = 30000');
    const state = await tidb.execute('SELECT @@SESSION.max_execution_time AS budget', null, {fullResult: true}) as FullResult;
    const row = state.rows?.[0];
    if (!row || Array.isArray(row) || Number(row.budget) !== 30_000) {
      throw new APIError('Database execution limit unavailable.', 503);
    }
    deadline.signal.throwIfAborted();
    const result = await tidb.execute(statement, args, {fullResult: true}) as FullResult;
    deadline.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export async function executeRows(
  statement: string,
  args: ExecuteArgs = null,
  signal?: AbortSignal,
) {
  const result = await executeSQL(statement, args, signal);
  return {
    statement: result.statement,
    types: result.types ?? {},
    rows: normalizeRows(result),
  };
}

export async function executeOneRow<T extends Record<string, any>>(
  statement: string,
  args: ExecuteArgs = null,
  signal?: AbortSignal,
) {
  const { rows } = await executeRows(statement, args, signal);
  return rows[0] as T | undefined;
}

function normalizeRows(result: FullResult): QueryRows {
  return (result.rows ?? []).map((row: Record<string, any>) => {
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => {
        if (result.types && BIG_NUMBER_TYPES.includes(result.types[key])) {
          return [key, Number(value)];
        }
        return [key, value];
      }),
    );
  });
}
