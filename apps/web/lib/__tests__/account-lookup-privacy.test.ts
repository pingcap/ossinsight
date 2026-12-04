import {NextRequest} from 'next/server';

jest.mock('../data-service/query', () => ({executeOneRow: jest.fn(async () => null)}));
jest.mock('../data-service/routes', () => ({}));

const previous = process.env.SUPPRESSED_GITHUB_ACCOUNTS;
beforeAll(() => { process.env.SUPPRESSED_GITHUB_ACCOUNTS = 'fixture-removed:4242'; });
afterAll(() => {
  if (previous === undefined) delete process.env.SUPPRESSED_GITHUB_ACCOUNTS;
  else process.env.SUPPRESSED_GITHUB_ACCOUNTS = previous;
});

test('the lookup routes use ordinary absence for removed and missing records', async () => {
  const {GET: login} = await import('../../app/gh/users/[username]/route');
  const {GET: id} = await import('../../app/gh/user/[id]/route');
  const {GET: repo} = await import('../../app/gh/repo/[owner]/[repo]/route');
  const {executeOneRow} = await import('../data-service/query');
  const {analyticsPage} = await import('../server/page-audit');
  const records = jest.spyOn(console, 'info').mockImplementation(() => {});
  const get = async (path: string) => {
    const request = new NextRequest('https://example.test' + path);
    const [, , type, value] = path.split('/');
    const response = type === 'users' ? await login(request, {params: Promise.resolve({username: value})})
      : type === 'user' ? await id(request, {params: Promise.resolve({id: value})})
        : await repo(request, {params: Promise.resolve({owner: value, repo: 'test'})});
    expect(response.status).toBe(404);
    expect(response.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/);
    expect(await response.json()).toEqual({data: null});
    return Array.from(response.headers.entries()).filter(([key]) => key !== 'x-request-id');
  };
  try {
    for (const [hidden, missing] of [
      ['/gh/users/fixture-removed', '/gh/users/fixture-absent'],
      ['/gh/user/4242', '/gh/user/9898'],
      ['/gh/repo/fixture-removed/test', '/gh/repo/fixture-absent/test'],
    ]) {
      jest.mocked(executeOneRow).mockClear();
      const headers = await get(hidden);
      expect(executeOneRow).not.toHaveBeenCalled();
      expect(await get(missing)).toEqual(headers);
      expect(executeOneRow).toHaveBeenCalledTimes(1);
    }
    for (const path of ['/analyze-user/fixture-removed', '/analyze/fixture-removed/test', '/compare/org/test/fixture-removed/test']) {
      const page = analyticsPage(path);
      expect(page).toBeDefined();
      expect(page!.resource).toBe(page!.route);
    }
    expect(JSON.stringify(records.mock.calls)).not.toMatch(/fixture-removed|4242/);
  } finally { records.mockRestore(); }
});
