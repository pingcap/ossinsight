import { PUBLIC_ANALYTICS_TABLES, PUBLIC_USER_VIEW } from './sql-policy';

/** Fail startup if the generated-SQL account can read app data or write data. */
export function validateAnalyticsGrants(database: string, grants: string[]): void {
  const identifier = '(\\*|`(?:``|[^`])+`|[A-Za-z0-9_]+)';
  const pattern = new RegExp(`^GRANT (.+?) ON ${identifier}\\.${identifier} TO .+$`, 'i');
  const unquote = (value: string) => value.replace(/^`|`$/g, '').replace(/``/g, '`');
  let hasSelect = false;
  for (const grant of grants) {
    const match = pattern.exec(grant);
    if (!match || /WITH GRANT OPTION/i.test(grant)) {
      throw new Error('Analytics credentials must have direct read-only grants, without roles or delegation');
    }
    const [, privilege, schema, table] = match;
    if (privilege.toUpperCase() === 'USAGE' && schema === '*' && table === '*') continue;
    const target = unquote(table);
    const privileges = privilege.toUpperCase().split(',').map(action => action.trim());
    // TiDB needs SHOW VIEW on the public projection to explain queries against it.
    if (unquote(schema) !== database || target === 'github_users' || !PUBLIC_ANALYTICS_TABLES.has(target) ||
        privileges.some(action => action !== 'SELECT' && !(target === PUBLIC_USER_VIEW && action === 'SHOW VIEW'))) {
      throw new Error('Analytics credentials may read only the approved public tables in the configured database');
    }
    if (privileges.includes('SELECT')) hasSelect = true;
  }
  if (!hasSelect) throw new Error('Analytics credentials have no public table SELECT grants');
}
