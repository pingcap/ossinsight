import {GET as byLogin} from '../../app/gh/users/[username]/route';
import {GET as byUserId} from '../../app/gh/user/[id]/route';
import {GET as byRepoId} from '../../app/gh/repositories/[id]/route';
import {GET as byRepoName} from '../../app/gh/repo/[owner]/[repo]/route';
import * as users from '../../app/gh/users/search/route';
import * as orgs from '../../app/gh/organizations/search/route';
import * as repos from '../../app/gh/repos/search/route';
import {getUserByLogin} from '../server/internal-api';

jest.mock('../server/internal-api', () => {
  const headers = {
    'Cache-Control': 'public, max-age=60', 'CDN-Cache-Control': 's-maxage=600',
    'Vercel-CDN-Cache-Control': 's-maxage=600', Expires: 'Wed, 01 Jan 2031 00:00:00 GMT',
  };
  return {
    getUserByLogin: jest.fn(), getUserById: () => null, getRepoById: () => null,
    getRepoByName: () => null, searchUsers: () => [], searchRepos: () => [],
    jsonDataResponse: (data: unknown, init?: ResponseInit) => Response.json({data}, {...init, headers}),
    corsPreflightResponse: () => new Response(null, {status: 204, headers}),
  };
});

function expectUncached(response: Response, status: number) {
  expect(response.status).toBe(status);
  for (const header of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
    expect(response.headers.get(header)).toBe('no-store');
  }
  expect(response.headers.has('Expires')).toBe(false);
}

test('profile and repository lookups recheck visibility without retaining a previous response', async () => {
  const request = new Request('https://example.test/gh/users/example');
  const lookup = {params: Promise.resolve({username: 'example'})};
  jest.mocked(getUserByLogin).mockResolvedValueOnce({
    id: 42, login: 'example', type: 'User', name: 'Example', bio: '', public_repos: 0,
  }).mockResolvedValueOnce(null);
  const visible = await byLogin(request, lookup);
  expectUncached(visible, 200);
  expect((await visible.json()).data.id).toBe(42);
  expectUncached(await byLogin(request, lookup), 404);
  expectUncached(await byUserId(request, {params: Promise.resolve({id: '42'})}), 404);
  expectUncached(await byRepoId(request, {params: Promise.resolve({id: '42'})}), 404);
  expectUncached(await byRepoName(request, {params: Promise.resolve({owner: 'example', repo: 'project'})}), 404);
});

test.each([users, orgs, repos])('search replies and preflights override upstream cache headers', async route => {
  expectUncached(await route.GET(new Request('https://example.test/gh/users/search')), 200);
  expectUncached(await route.GET(new Request('https://example.test/gh/users/search?keyword=one&keyword=two')), 400);
  expectUncached(await route.OPTIONS(), 204);
});
