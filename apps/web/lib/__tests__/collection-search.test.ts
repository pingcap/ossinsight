import {renderToStaticMarkup} from 'react-dom/server';
import CollectionsPage from '../../app/collections/page';
import {GET as api} from '../../app/api/collections/route';
import {GET as collections} from '../../app/collections/api/route';
import {GET as mcp} from '../../app/api/mcp/route';
import {searchCollections} from '../server/internal-api';
import {executeOneRow, executeRows} from '../data-service/query';
import {normalizeSearchKeyword} from '../server/search-keyword';

jest.mock('../data-service/query', () => ({executeOneRow: jest.fn(), executeRows: jest.fn()}));
jest.mock('../data-service/routes', () => ({}));
jest.mock('../../app/collections/content', () => ({CollectionsList: () => null}));
jest.mock('../../components/ShareButtons', () => () => null);
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(executeOneRow).mockResolvedValue({total: 1});
  jest.mocked(executeRows).mockResolvedValue({rows: [{id: 2, name: 'Cloud Data_Set'}], types: {}, statement: ''});
});

test.each(['x'.repeat(101), 'Data%', 'x\nquery', '_'])('invalid terms leave the warehouse idle', async raw => {
  const value = encodeURIComponent(raw);
  const callers = [
    api(new Request('https://example.test/api/collections?q=' + value)),
    collections(new Request('https://example.test/collections/api?keyword=' + value)),
    mcp(new Request('https://example.test/api/mcp?action=search&q=' + value)),
  ];
  for (const response of await Promise.all(callers)) {
    expect(response.status).toBe(400);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  }
  expect(await (await callers[2]).json()).toEqual({ok: false, error: 'Invalid search term.'});
  expect(executeOneRow).not.toHaveBeenCalled();
  expect(executeRows).not.toHaveBeenCalled();
});

test('count and page use the same bound, literal, case-insensitive substring', async () => {
  const result = await searchCollections({keyword: '  Data_Set   A  ', page: 2, pageSize: 5});
  expect(result.keyword).toBe('Data_Set A');
  expect(result.pagination).toMatchObject({page: 2, pageSize: 5, total: 1});
  for (const mock of [jest.mocked(executeOneRow), jest.mocked(executeRows)]) {
    const [sql, args] = mock.mock.calls[0];
    expect(sql).toContain("LIKE CONCAT('%', LOWER(:term), '%') ESCAPE '!'");
    expect(sql).toContain('c.public = 1');
    expect(sql).toContain('c.deleted_at IS NULL');
    expect(args).toEqual({term: 'Data!_Set A', limit: 5, offset: 5});
  }
});

test.each(['', '日本語', 'Vector Database & Vector Store', 'Model Context Protocol (MCP) Client', 'a'.repeat(100)])(
  'collection searches preserve valid names and the empty browse request', async keyword => {
    expect((await searchCollections({keyword})).keyword).toBe(keyword);
  },
);

test('GitHub identity searches retain their existing alphabet', () => {
  expect(normalizeSearchKeyword('AI & ML')).toBeNull();
});

test('the collections page offers a new search before starting any warehouse queries for an invalid term', async () => {
  const page = await CollectionsPage({searchParams: Promise.resolve({q: 'x'.repeat(101)})});
  const html = renderToStaticMarkup(page);
  expect(html).toContain('Enter up to 100 characters');
  expect(html).toContain('action="/collections"');
  expect(executeOneRow).not.toHaveBeenCalled();
  expect(executeRows).not.toHaveBeenCalled();
});
