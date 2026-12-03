import {accountSuppression, parseSuppressedAccounts, requestAuditContext, type SuppressedAccount} from '@ossinsight/types';
export {parseSuppressedAccounts, type SuppressedAccount};

function segment(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function createSuppression(accounts: ReadonlyArray<SuppressedAccount>) {
  const policy = accountSuppression(accounts);
  const {isSuppressedLogin, isSuppressedAccountId} = policy;

  /**
   * Classifies a request that would show a suppressed account.
   * `page` is a document a person opens; `data` is a JSON or image route. Returns null for everything else.
   */
  function suppressedRequestKind(pathname: string, searchParams: URLSearchParams): 'page' | 'data' | null {
    if (accounts.length === 0) {
      return null;
    }
    const parts = pathname.split('/').filter(Boolean).map(segment);
    const [first, second, third, fourth] = parts;

    if (first === 'analyze-user' && isSuppressedLogin(second)) {
      return 'page';
    }
    // /analyze/<owner> and /analyze/<owner>/<repo>, including sub-pages and generated images.
    if (first === 'analyze' && isSuppressedLogin(second)) {
      return 'page';
    }
    // /compare/<owner1>/<repo1>/<owner2>/<repo2>
    if (first === 'compare' && (isSuppressedLogin(second) || isSuppressedLogin(fourth))) {
      return 'page';
    }

    if (first === 'gh') {
      if (second === 'users' && isSuppressedLogin(third)) return 'data';
      if (second === 'user' && isSuppressedAccountId(third)) return 'data';
      if (second === 'repo' && isSuppressedLogin(third)) return 'data';
    }
    if (first === 'api' && second === 'avatar' && isSuppressedLogin(third)) {
      return 'data';
    }

    if (first === 'q' || first === 'gh' || first === 'api') {
      for (const [key, value] of searchParams.entries()) {
        if (policy.hasSuppressedParameter({[key]: value})) return 'data';
      }
    }

    return null;
  }

  return {...policy, suppressedRequestKind};
}

export const { hasSuppressedAccounts, isVisibleRepository, isSuppressedLogin, isSuppressedAccountId, isSuppressedRepoName, hasSuppressedParameter, visibleRows, suppressedRequestKind } =
  createSuppression(parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS));

/** These handlers check the account before returning data or contacting an avatar provider. */
export function isAccountLookupPath(path: string): boolean {
  return /^\/gh\/(?:users\/(?!search(?:\/|$))[^/]+|user\/[^/]+|repo\/[^/]+\/[^/]+)\/?$/.test(path)
    || /^\/api\/avatar\/[^/]+\/?$/.test(path);
}

/** Keep removed identities out of logs even when the normal handler serves the response. */
export function accountSafeAuditContext(route: string, rawURL?: string) {
  if (rawURL) {
    const url = new URL(rawURL, 'https://audit.invalid');
    if (suppressedRequestKind(url.pathname, url.searchParams)) return requestAuditContext(route);
  }
  return requestAuditContext(route, rawURL);
}
