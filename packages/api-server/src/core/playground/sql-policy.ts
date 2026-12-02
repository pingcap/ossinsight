import {
  describeSQL as describe,
  enforceSQLPolicy as enforce,
  preparePlaygroundSQL as prepare,
  positiveId as parsePositiveId,
  SQLPolicyError,
  SQLPolicy,
} from '@ossinsight/sql-policy';
import { BadParamsError } from '../runner/query/QueryParser';

export { PUBLIC_ANALYTICS_TABLES, SQLPolicy } from '@ossinsight/sql-policy';

// Preserve the API server's existing parameter-error contract.
function apiPolicy<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof SQLPolicyError) throw new BadParamsError('playground', error.message);
    throw error;
  }
}

export function positiveId(value: unknown): number {
  return apiPolicy(() => parsePositiveId(value));
}

export function enforceSQLPolicy(sql: string, policy: SQLPolicy = {}): string {
  return apiPolicy(() => enforce(sql, policy));
}

export function describeSQL(sql: string, policy: SQLPolicy) {
  return apiPolicy(() => describe(sql, policy));
}

export function preparePlaygroundSQL(sql: string, accounts: Parameters<typeof prepare>[1]) {
  return apiPolicy(() => prepare(sql, accounts));
}
