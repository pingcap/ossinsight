import { createSuppression, parseSuppressedAccounts } from '@/lib/suppressed-profiles';

const suppression = createSuppression(parseSuppressedAccounts('Example-User:4242, other:7'));
const kind = (url: string) => {
  const parsed = new URL(url, 'https://ossinsight.io');
  return suppression.suppressedRequestKind(parsed.pathname, parsed.searchParams);
};

describe('suppressed accounts', () => {
  it('parses complete login:id lists and rejects a partially invalid configuration', () => {
    expect(parseSuppressedAccounts('Example-User:4242, other:7')).toEqual([
      { login: 'example-user', id: 4242 },
      { login: 'other', id: 7 },
    ]);
    expect(parseSuppressedAccounts(undefined)).toEqual([]);
    expect(parseSuppressedAccounts('')).toEqual([]);
    for (const invalid of ['bad/login:1', 'name:abc', 'name:0', 'name:9007199254740992', 'name:8:extra', '']) {
      expect(() => parseSuppressedAccounts('private-fixture:7,' + invalid)).toThrow(
        /^Invalid SUPPRESSED_GITHUB_ACCOUNTS entry at position 2[.]$/);
    }
  });

  it('blocks the profile, organization, repository and compare pages of the account', () => {
    expect(kind('/analyze-user/example-user')).toBe('page');
    expect(kind('/analyze-user/EXAMPLE-USER')).toBe('page');
    expect(kind('/analyze/example-user')).toBe('page');
    expect(kind('/analyze/example-user/some-repo')).toBe('page');
    expect(kind('/analyze/example-user/some-repo/opengraph-image')).toBe('page');
    expect(kind('/compare/pingcap/tidb/example-user/some-repo')).toBe('page');
    expect(kind('/analyze-user/example%2Duser')).toBe('page');
  });

  it('blocks data routes that name the account by login or by id', () => {
    expect(kind('/gh/users/example-user')).toBe('data');
    expect(kind('/gh/user/4242')).toBe('data');
    expect(kind('/gh/repo/example-user/some-repo')).toBe('data');
    expect(kind('/api/avatar/example-user')).toBe('data');
    expect(kind('/q/personal-overview?userId=4242')).toBe('data');
    expect(kind('/api/q/personal-languages?user_id=4242')).toBe('data');
    expect(kind('/api/q/orgs/overview?ownerId=4242')).toBe('data');
  });

  it('checks every organization in a named query before dispatch', () => {
    for (const route of ['/q', '/api/q', '/api/queries']) {
      const query = route + '/organizations/list-merged-pr-creators';
      expect(kind(query + '?orgs=allowed&orgs=Example-User')).toBe('data');
      expect(kind(query + '?orgs=allowed&orgs=another-org')).toBeNull();
    }
  });

  it('compares the numeric identity used by the data route', () => {
    for (const value of ['004242', '4242.0', '4.242e3', '0x1092']) {
      expect(suppression.isSuppressedAccountId(value)).toBe(true);
    }
    for (const value of ['4243', '4242.1', 'not-a-number', '']) {
      expect(suppression.isSuppressedAccountId(value)).toBe(false);
    }
  });

  it('leaves every other request alone', () => {
    expect(kind('/analyze-user/someone-else')).toBeNull();
    expect(kind('/analyze/example-user-2/repo')).toBeNull();
    expect(kind('/analyze/pingcap/example-user')).toBeNull();
    expect(kind('/gh/user/42420')).toBeNull();
    expect(kind('/q/personal-overview?userId=42420')).toBeNull();
    expect(kind('/q/events-total?repoId=4242')).toBeNull();
    expect(kind('/collections/example-user')).toBeNull();
    expect(kind('/')).toBeNull();
  });

  it('filters accounts and their repositories out of result lists', () => {
    expect(suppression.isSuppressedLogin('Example-User')).toBe(true);
    expect(suppression.isSuppressedAccountId('4242')).toBe(true);
    expect(suppression.isSuppressedAccountId(4242)).toBe(true);
    expect(suppression.isSuppressedRepoName('example-user/some-repo')).toBe(true);
    expect(suppression.isSuppressedRepoName('pingcap/example-user')).toBe(false);
  });

  it('does nothing when no account is configured', () => {
    const none = createSuppression([]);
    expect(none.suppressedRequestKind('/analyze-user/example-user', new URLSearchParams())).toBeNull();
    expect(none.isSuppressedLogin('example-user')).toBe(false);
  });
});
