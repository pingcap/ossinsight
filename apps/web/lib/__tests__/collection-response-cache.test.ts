import {GET as mcp, dynamic as mcpRendering} from '../../app/api/mcp/route';
import {GET as trending, dynamic as trendingRendering} from '../../app/trending/ai/api/route';
import {getCollectionRanking, listCollections} from '../server/internal-api';

jest.mock('../server/internal-api', () => ({
  listCollections: jest.fn(), getCollectionRanking: jest.fn(),
  jsonResponse: (data: unknown) => Response.json(data, {headers: {'Cache-Control': 'max-age=60'}}),
}));
jest.mock('../data-quality', () => ({
  ...jest.requireActual('../data-quality'), isAITrendingRankingUnavailable: () => false,
}));

function expectFresh(response: Response) {
  expect(response.status).toBe(200);
  for (const name of ['Cache-Control', 'CDN-Cache-Control', 'Vercel-CDN-Cache-Control']) {
    expect(response.headers.get(name)).toBe('no-store');
  }
  expect(response.headers.has('Expires')).toBe(false);
}

test('MCP collection listings recheck visibility on the next request', async () => {
  expect(mcpRendering).toBe('force-dynamic');
  jest.mocked(listCollections).mockResolvedValueOnce([{id: 1, name: 'example'}] as any).mockResolvedValueOnce([]);
  const request = new Request('https://example.test/api/mcp?action=collections');
  const before = await mcp(request);
  expectFresh(before);
  expect((await before.json()).data).toHaveLength(1);
  const after = await mcp(request);
  expectFresh(after);
  expect((await after.json()).data).toEqual([]);
});

test('AI rankings do not cache the last visible repository at a browser or CDN', async () => {
  expect(trendingRendering).toBe('force-dynamic');
  jest.mocked(getCollectionRanking)
    .mockResolvedValueOnce({data: [{repo_id: 1, repo_name: 'example/repo', total: 10}]} as any)
    .mockResolvedValueOnce({data: []} as any);
  const request = new Request('https://example.test/trending/ai/api?category=RAG');
  const before = await trending(request);
  expectFresh(before);
  expect((await before.json()).repos).toHaveLength(1);
  const after = await trending(request);
  expectFresh(after);
  expect((await after.json()).repos).toEqual([]);
});
