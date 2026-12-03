const ownerPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const loginPattern = /^(?:[A-Za-z0-9][A-Za-z0-9-]{0,38}|[A-Za-z0-9][A-Za-z0-9-]{0,63}\[bot\])$/;
const repositoryPattern = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;

export const githubOwnerSchema = {type: 'string', minLength: 1, maxLength: 39, pattern: ownerPattern.source} as const;
export const githubLoginSchema = {type: 'string', minLength: 1, maxLength: 69, pattern: loginPattern.source} as const;
export const githubRepositorySchema = {type: 'string', minLength: 1, maxLength: 100, pattern: repositoryPattern.source} as const;
export const githubIdSchema = {type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER} as const;

/** Route parameters are already decoded by the router. Never decode them again. */
export function isGitHubOwner(value: unknown): value is string {
  return typeof value === 'string' && ownerPattern.test(value);
}

export function isGitHubLogin(value: unknown): value is string {
  return typeof value === 'string' && loginPattern.test(value);
}

export function isGitHubRepository(value: unknown): value is string {
  return typeof value === 'string' && repositoryPattern.test(value);
}

export function isCollectionSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]{1,150}$/.test(value);
}
