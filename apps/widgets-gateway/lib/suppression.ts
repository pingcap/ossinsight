import type {SuppressedAccount} from './github-account-list';
export {parseSuppressedAccounts, type SuppressedAccount} from './github-account-list';

/** Widget parameters that name an account by its numeric id. */
const ACCOUNT_ID_PARAMS = ['user_id', 'owner_id'];

/** Only these paths are rendered by the gateway's own thumbnail handler. */
export function isThumbnailPath(pathname: string): boolean {
  return pathname === '/api/thumbnail' || /^\/widgets\/[^/]+\/[^/]+\/thumbnail\.png$/.test(pathname);
}

/** An account-bound image must recheck visibility before reusing a snapshot. */
export function hasAccountSelector(url: URL): boolean {
  return ACCOUNT_ID_PARAMS.some(name => url.searchParams.has(name));
}

/** True when the request would show a widget or page about a suppressed account. */
export function isSuppressedRequest(url: URL, accounts: ReadonlyArray<SuppressedAccount>): boolean {
  if (accounts.length === 0) {
    return false;
  }
  for (const param of ACCOUNT_ID_PARAMS) {
    for (const value of url.searchParams.getAll(param)) {
      const id = Number(value);
      if (Number.isSafeInteger(id) && id > 0 && accounts.some(account => account.id === id)) {
        return true;
      }
    }
  }
  // /analyze/<login> pages and images of the widget service.
  const [first, second] = url.pathname.split('/').filter(Boolean);
  if (first === 'analyze' && second) {
    let login = second;
    try {
      login = decodeURIComponent(second);
    } catch {
      // keep the raw segment
    }
    return accounts.some((account) => account.login === login.toLowerCase());
  }
  return false;
}
