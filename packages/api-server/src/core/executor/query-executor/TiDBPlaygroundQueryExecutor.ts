import {createHash} from 'node:crypto';
import {Connection, Pool, QueryOptions} from "mysql2/promise";
import {Counter, Histogram} from 'prom-client';
import {Fields, Rows, Values} from './QueryExecutor';
import {parseSuppressedAccounts} from '@ossinsight/types';
import {enforceSQLPolicy, preparePlaygroundSQL} from '../../playground/sql-policy';
import pino from "pino";
import { TiDBQueryExecutor } from "./TiDBQueryExecutor";
import { decoratePoolConnections } from "../../db/pool-decorator";
import {DEFAULT_PLAYGROUND_QUERY_TIMEOUT, validatePlaygroundQueryTimeout} from '../../playground/limitation';

export class TiDBPlaygroundQueryExecutor extends TiDBQueryExecutor {
  protected readonly logger: pino.Logger = this.pLogger.child({ module: 'tidb-query-executor' });

  private readonly suppressedAccounts = parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS);

  // Scope persisted answers to the same policy used for execution. The digest stays in the database cache key.
  readonly accountPolicyVersion = this.suppressedAccounts.length
    ? createHash('sha256').update(JSON.stringify(this.suppressedAccounts.map(({id, login}) => [id, login]).sort())).digest('hex')
    : undefined;

  // All entry points (including queued jobs, EXPLAIN and shadow execution) pass
  // here. A caller cannot bypass policy by invoking executeWithConn directly.
  async executeWithConnInternal<T extends Rows>(
    timer: Histogram, counter: Counter, conn: Connection,
    queryKey: string, input: string | QueryOptions, values?: Values,
  ): Promise<[T, Fields]> {
    const statement = typeof input === 'string' ? input : input.sql;
    const prepared = this.suppressedAccounts.length
      ? preparePlaygroundSQL(statement, this.suppressedAccounts)
      : {sql: enforceSQLPolicy(statement), values: typeof input === 'string' ? values : input.values};
    const requested = typeof input === 'string' ? undefined : input.timeout;
    const timeout = Number.isSafeInteger(requested) && requested! > 0
      ? Math.min(requested!, this.statementTimeoutMs) : this.statementTimeoutMs;
    const safeInput = {...(typeof input === 'string' ? {} : input), ...prepared, timeout};
    try {
      // Also enforce the budget for externally supplied/reused connections and
      // smaller per-query budgets. The AST serializer strips caller SQL hints.
      await conn.execute({sql: `SET SESSION max_execution_time = ${timeout}`, timeout: Math.min(timeout, 5000)});
      return await super.executeWithConnInternal<T>(timer, counter, conn, queryKey, safeInput);
    } catch (error: any) {
      const timedOut = error?.code === 'PROTOCOL_SEQUENCE_TIMEOUT';
      if (timedOut) conn.destroy();
      if (this.accountPolicyVersion) {
        // Driver diagnostics can include the private parameters or rewritten statement.
        const failure = new Error('Analytics query could not be completed.');
        throw timedOut ? Object.assign(failure, {code: 'PROTOCOL_SEQUENCE_TIMEOUT'}) : failure;
      }
      throw error;
    }
  }

  constructor(
    pool: Pool,
    shadowPool?: Pool | null,
    pLogger: pino.Logger = pino(),
    connectionLimits: string[] = [],
    readonly statementTimeoutMs = DEFAULT_PLAYGROUND_QUERY_TIMEOUT,
  ) {
    super(pool, shadowPool, pLogger);
    validatePlaygroundQueryTimeout(statementTimeoutMs);
    // Keep server parsing consistent with the MySQL parser used for authorization.
    const initialSql = [...connectionLimits, "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION'",
      `SET SESSION max_execution_time = ${statementTimeoutMs}`];
    decoratePoolConnections(this.logger, this.pool, { initialSql });
    if (this.shadowPool) {
      decoratePoolConnections(this.logger, this.shadowPool, { initialSql });
    }
  }
}
