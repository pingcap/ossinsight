import { isRepositoryName } from './collection-store.mjs';

const githubAPI = 'https://api.github.com';

function renamePath(location) {
  if (!location) return null;
  let url;
  try {
    url = new URL(location, githubAPI);
  } catch {
    return null;
  }
  if (url.origin !== githubAPI || url.username || url.password || url.search || url.hash) return null;
  if (/^\/repositories\/[1-9][0-9]*$/.test(url.pathname)) return url.pathname;
  if (url.pathname.startsWith('/repos/') && isRepositoryName(url.pathname.slice(7))) return url.pathname;
  return null;
}

export function createRepositoryChecker(tokens, request = fetch) {
  let tokenIndex = 0;
  function read(path) {
    const headers = { 'User-Agent': 'ossinsight-verify', Accept: 'application/json' };
    if (tokens.length) headers.Authorization = `token ${tokens[tokenIndex++ % tokens.length]}`;
    return request(githubAPI + path, { headers, redirect: 'manual' });
  }

  return async function checkRepo(name) {
    if (!isRepositoryName(name)) throw new TypeError('Invalid repository name');
    const response = await read('/repos/' + name);
    if (response.status === 301) {
      const path = renamePath(response.headers.get('location'));
      let newName = null;
      if (path) {
        const follow = await read(path);
        if (follow.ok) {
          const data = await follow.json();
          if (isRepositoryName(data?.full_name)) newName = data.full_name;
        }
      }
      return { exists: true, renamed: true, newName };
    }
    if (response.status === 404) return { exists: false, renamed: false };
    if (response.status !== 200) {
      throw new Error(`Could not verify ${name}: GitHub API returned ${response.status}`);
    }
    return { exists: true, renamed: false };
  };
}
