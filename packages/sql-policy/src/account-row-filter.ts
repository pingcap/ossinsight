export const PUBLIC_USER_VIEW = 'explorer_public_github_users';

export interface FilterAccount {
  readonly id: number;
  readonly login: string;
}

const hasId = (column: string) => `FIND_IN_SET(COALESCE(CAST(${column} AS CHAR), ''), policy.ids) > 0`;
const hasLogin = (column: string) => `FIND_IN_SET(LOWER(COALESCE(${column}, '')), policy.logins) > 0`;
const repoOwner = (table: string) => hasLogin(`SUBSTRING_INDEX(${table}.repo_name, '/', 1)`);
const excludedRepo = (table: string) =>
  `(${hasId(table + '.owner_id')} OR ${hasLogin(table + '.owner_login')} OR ${repoOwner(table)})`;

// Trending IDs identify observations, not repositories. Resolve topic ownership
// by repository ID and trending ownership by name. Events also carry historical
// actor, creator, organization and repository names independently of the catalog.
const predicates: Readonly<Record<string, string>> = {
  [PUBLIC_USER_VIEW]: `NOT (${hasId('src.id')} OR ${hasLogin('src.login')})`,
  github_repos: `NOT ${excludedRepo('src')}`,
  github_repo_topics: `EXISTS (SELECT 1 FROM github_repos AS repo
    WHERE repo.repo_id = src.repo_id AND NOT ${excludedRepo('repo')})`,
  trending_repos: `NOT (${repoOwner('src')}) AND NOT EXISTS (SELECT 1 FROM github_repos AS repo
    WHERE repo.repo_name = src.repo_name AND ${excludedRepo('repo')})`,
  github_events: `NOT (${hasId('src.actor_id')} OR ${hasLogin('src.actor_login')}
    OR ${hasId('src.org_id')} OR ${hasLogin('src.org_login')}
    OR ${hasId('src.creator_user_id')} OR ${hasLogin('src.creator_user_login')} OR ${repoOwner('src')})
    AND NOT EXISTS (SELECT 1 FROM github_repos AS repo
      WHERE repo.repo_id = src.repo_id AND ${excludedRepo('repo')})`,
};

export class AccountRowFilter {
  private readonly sources = new Set<string>();

  private readonly prefix: string;

  constructor(private readonly accounts: ReadonlyArray<FilterAccount>, query: string) {
    // User-defined CTEs and aliases retain their original names.
    const used = new Set(query.toLowerCase().match(/ossinsight_visible\d*_/g) || []);
    let prefix = 'ossinsight_visible_';
    for (let suffix = 1; used.has(prefix); suffix++) {
      prefix = `ossinsight_visible${suffix}_`;
    }
    this.prefix = prefix;
  }

  isReserved(name: string) {
    return name.startsWith(this.prefix);
  }

  source(table: string) {
    if (!Object.prototype.hasOwnProperty.call(predicates, table)) throw new Error('Unsupported privacy filter source');
    this.sources.add(table);
    return this.prefix + table;
  }

  prepare(query: string) {
    if (!this.sources.size) return {sql: query, values: [] as string[]};
    const ids = this.accounts.map(account => String(account.id)).join(',');
    const logins = this.accounts.map(account => account.login.toLowerCase()).join(',');
    const values: string[] = [];
    const relations = Array.from(this.sources, table => {
      values.push(ids, logins);
      // These bound parameters precede all caller SQL. Only the physical
      // table's own columns are projected into the authorized query.
      return `${this.prefix}${table} AS (SELECT src.* FROM ${table} AS src
        CROSS JOIN (SELECT ? AS ids, ? AS logins) AS policy WHERE ${predicates[table]})`;
    });
    const withClause = /^WITH\s+/i;
    const separator = withClause.test(query) ? ', ' : ' ';
    return {sql: 'WITH ' + relations.join(', ') + separator + query.replace(withClause, ''), values};
  }
}
