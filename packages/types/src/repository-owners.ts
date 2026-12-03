export interface RepositoryOwnerRow {
  id: number;
  fullName: string;
  ownerId: number;
  ownerLogin: string;
}

/** Resolve only the selected catalog IDs; bind the values through the database driver. */
export function repositoryOwnersSQL(count: number) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error('Invalid repository lookup size.');
  const placeholders = Array(count).fill('?').join(', ');
  return `SELECT repo_id AS id, repo_name AS fullName, owner_id AS ownerId, owner_login AS ownerLogin
    FROM github_repos WHERE is_deleted = 0 AND repo_id IN (${placeholders})`;
}

export function visibleRecommendations(
  configured: ReadonlyArray<{id: number; fullName: string}>,
  owners: ReadonlyArray<RepositoryOwnerRow>,
  policy: {isSuppressedRepoName: (name: string) => boolean; isVisibleRepository: (name: string, id: number, login: string) => boolean},
) {
  const current = new Map(owners.map(row => [Number(row.id), row]));
  return configured.flatMap(item => {
    const row = current.get(item.id);
    if (!row || policy.isSuppressedRepoName(item.fullName) || !policy.isVisibleRepository(row.fullName, row.ownerId, row.ownerLogin)) return [];
    return [{id: item.id, fullName: row.fullName}];
  });
}
