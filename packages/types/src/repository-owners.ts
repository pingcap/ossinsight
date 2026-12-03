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

/** Inspect validated catalog parameters, including defaults. Repository IDs are a distinct namespace. */
export async function queryRepositoriesVisible(
  params: Record<string, unknown>,
  visible: (name: string, id: number, login: string) => boolean,
  lookup: (sql: string, ids: number[]) => Promise<ReadonlyArray<RepositoryOwnerRow>>,
): Promise<boolean> {
  const ids = new Set<number>();
  for (const [name, value] of Object.entries(params)) {
    if (!['repoid', 'repoids'].includes(name.replace(/_/g, '').toLowerCase())) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      const id = Number(item);
      if ((typeof item !== 'number' && typeof item !== 'string') || !Number.isSafeInteger(id) || id < 1) return false;
      ids.add(id);
    }
  }
  if (!ids.size) return true;
  if (ids.size > 100) return false;
  const owners = await lookup(repositoryOwnersSQL(ids.size), [...ids]);
  const allowed = new Set(owners.filter(row => visible(row.fullName, row.ownerId, row.ownerLogin)).map(row => Number(row.id)));
  return [...ids].every(id => allowed.has(id));
}
