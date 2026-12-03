/**
 * GitHub accounts whose owners asked us to stop showing their data.
 *
 * A suppressed account gets no profile, organization or repository pages, is left out of
 * search results, and cannot be looked up through this app's data routes.
 *
 * The list is deliberately not in this repository: naming someone here would publish the fact
 * that they asked to be removed. It comes from the SUPPRESSED_GITHUB_ACCOUNTS environment
 * variable, a comma-separated list of `login:id` pairs, for example `some-login:12345,other:678`.
 * Both parts are needed because pages address accounts by login and queries address them by id.
 */
export interface SuppressedAccount {
  login: string;
  id: number;
}

export function parseSuppressedAccounts(value: string | undefined): SuppressedAccount[] {
  const accounts: SuppressedAccount[] = [];
  for (const entry of (value ?? '').split(',')) {
    const [login, id] = entry.trim().split(':');
    if (!login || !/^[A-Za-z0-9-]+$/.test(login) || !/^[0-9]+$/.test(id ?? '')) {
      continue;
    }
    const value = Number(id);
    if (Number.isSafeInteger(value) && value > 0) accounts.push({login: login.toLowerCase(), id: value});
  }
  return accounts;
}

// These columns denote account identities in the public query catalogs. A
// repository or collection ID belongs to a different namespace.
const loginColumns = new Set([
  'login', 'username', 'userlogin', 'actorlogin', 'orglogin', 'ownerlogin', 'githublogin', 'authorlogin',
  'contributorlogin', 'participantlogin', 'reviewerlogin', 'reviewedactorlogin', 'openedactorlogin', 'mergedactorlogin',
]);
const idColumns = new Set(['userid', 'actorid', 'orgid', 'ownerid', 'githubuserid', 'authorid', 'contributorid', 'participantid', 'reviewerid']);
const repoColumns = new Set(['reponame', 'repositoryname', 'repofullname', 'fullname']);
const loginListColumns = new Set(['contributorlogins', 'participantlogins', 'actorlogins']);
const accountParams = new Set(['owner', 'user', 'username', 'orgs']);
const columnName = (name: string) => name.replace(/_/g, '').toLowerCase();

export function accountSuppression(accounts: ReadonlyArray<SuppressedAccount>) {
  const logins = new Set(accounts.map((account) => account.login.toLowerCase()));
  const ids = new Set(accounts.map((account) => account.id));

  function isSuppressedLogin(login: string | null | undefined): boolean {
    return typeof login === 'string' && logins.has(login.toLowerCase());
  }

  function isSuppressedAccountId(id: number | string | null | undefined): boolean {
    const value = Number(id);
    return Number.isSafeInteger(value) && value > 0 && ids.has(value);
  }

  /** `owner/name`: true when the owner is a suppressed account. */
  function isSuppressedRepoName(fullName: string | null | undefined): boolean {
    return typeof fullName === 'string' && isSuppressedLogin(fullName.split('/')[0]);
  }

  function isVisibleRepository(fullName: string, ownerId: number | string | undefined, ownerLogin: string | undefined) {
    if (!accounts.length) return true;
    const id = Number(ownerId);
    return Number.isSafeInteger(id) && id > 0 && typeof ownerLogin === 'string' && ownerLogin.length > 0 &&
      typeof fullName === 'string' && fullName.includes('/') && !isSuppressedAccountId(id) &&
      !isSuppressedLogin(ownerLogin) && !isSuppressedRepoName(fullName);
  }

  function hasSuppressedParameter(params: Record<string, unknown>, declarations: ReadonlyArray<{name: string; default?: unknown}> = []): boolean {
    if (!accounts.length) return false;
    function matches(key: string, raw: unknown): boolean {
      const name = columnName(key);
      const values = Array.isArray(raw) ? raw : [raw];
      return values.some(value =>
        (idColumns.has(name) && (typeof value === 'string' || typeof value === 'number') && isSuppressedAccountId(value)) ||
        ((loginColumns.has(name) || accountParams.has(name)) && typeof value === 'string' && isSuppressedLogin(value)));
    }
    return Object.entries(params).some(([key, raw]) => matches(key, raw)) || declarations.some(param =>
      params[param.name] == null && param.default != null && matches(param.name, param.default));
  }

  function visibleRows<T extends object>(rows: T[], fields?: ReadonlyArray<string>): T[] {
    if (!accounts.length) return rows;
    const visible: T[] = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const positional = Array.isArray(row);
      const keys = positional ? fields : Object.keys(row);
      if (!keys || (positional && keys.length !== row.length) || keys.some(key => typeof key !== 'string')) continue;
      const names = keys.map(columnName);
      // Generic id denotes an account in user lookups that also include login.
      const hasLogin = names.includes('login');
      const hasGitHubLogin = names.includes('githublogin');
      let output = row;
      let hide = false;
      for (const [index, key] of keys.entries()) {
        const name = names[index];
        const value: unknown = positional ? row[index] : (row as Record<string, unknown>)[key];
        if ((loginColumns.has(name) && typeof value === 'string' && isSuppressedLogin(value)) ||
            ((idColumns.has(name) || (name === 'id' && hasLogin) || (name === 'githubid' && hasGitHubLogin)) &&
              (typeof value === 'string' || typeof value === 'number') && isSuppressedAccountId(value)) ||
            (repoColumns.has(name) && typeof value === 'string' && value.includes('/') && isSuppressedRepoName(value))) {
          hide = true;
          break;
        }
        if (loginListColumns.has(name) && value != null) {
          const logins = typeof value === 'string' ? value.split(',') : value;
          if (!Array.isArray(logins) || !logins.every(login => typeof login === 'string')) {
            hide = true;
            break;
          }
          const allowed = logins.filter(login => !isSuppressedLogin(login.trim()));
          if (allowed.length !== logins.length) {
            const filtered = typeof value === 'string' ? allowed.join(',') : allowed;
            if (output === row) output = (positional ? [...row] : {...row}) as T;
            if (Array.isArray(output)) output[index] = filtered;
            else (output as Record<string, unknown>)[key] = filtered;
          }
        }
      }
      if (!hide) visible.push(output);
    }
    return visible;
  }

  return {hasSuppressedAccounts: accounts.length > 0, isVisibleRepository,
    isSuppressedLogin, isSuppressedAccountId, isSuppressedRepoName, hasSuppressedParameter, visibleRows};
}
