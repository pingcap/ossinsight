import { BadParamsError } from '../runner/query/QueryParser';
import { describeSQL, positiveId } from './sql-policy';

export class SqlParser {
  constructor(private readonly type: 'repo' | 'user', private readonly id: string, private readonly sql: string) {}

  public sqlify(): string {
    return this.describe().sql;
  }

  public describe() {
    if (this.type !== 'repo' && this.type !== 'user') {
      throw new BadParamsError('playground', 'Invalid scope type');
    }
    return describeSQL(this.sql, {
      scope: { field: this.type === 'repo' ? 'repo_id' : 'actor_id', id: positiveId(this.id) },
      maxRows: 100,
    });
  }
}
