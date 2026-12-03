import {accountSuppression, parseSuppressedAccounts} from '@ossinsight/types';

export interface RepositoryOwner {
  owner_id?: number | string | null;
  owner_login?: string | null;
}

export function createRepositoryVisibilityFilter() {
  const policy = accountSuppression(parseSuppressedAccounts(process.env.SUPPRESSED_GITHUB_ACCOUNTS));
  return (repoName: string, owner: RepositoryOwner) =>
    !policy.isSuppressedRepoName(repoName) &&
    !policy.isSuppressedAccountId(owner.owner_id) &&
    !policy.isSuppressedLogin(owner.owner_login);
}
