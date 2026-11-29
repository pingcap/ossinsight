import { archivedRouteKind, isArchiveMode, isArchiveOnlyPath } from '../site-mode';

describe('isArchiveOnlyPath', () => {
  it('covers the archive privacy notice only', () => {
    expect(isArchiveOnlyPath('/privacy')).toBe(true);
    expect(isArchiveOnlyPath('/privacy/x')).toBe(false);
    expect(isArchiveOnlyPath('/data')).toBe(false);
    expect(isArchiveOnlyPath('/')).toBe(false);
  });
});

describe('isArchiveMode', () => {
  it('is on only when OSSINSIGHT_SITE_MODE is exactly "archive"', () => {
    expect(isArchiveMode({ OSSINSIGHT_SITE_MODE: 'archive' })).toBe(true);
    expect(isArchiveMode({})).toBe(false);
    expect(isArchiveMode({ OSSINSIGHT_SITE_MODE: '' })).toBe(false);
    expect(isArchiveMode({ OSSINSIGHT_SITE_MODE: 'live' })).toBe(false);
  });
});

describe('archivedRouteKind', () => {
  it.each([
    '/api/explorer/ask',
    '/api/mcp',
    '/api/q/repos',
    '/q/stars-total',
    '/q/explain/stars-total',
    '/gh/repo/pingcap/tidb',
    '/gh/users/search',
    '/collections/api',
    '/collections/api/hot',
    '/collections/api/10001/ranking',
    '/trending/ai/api',
  ])('answers data route %s with 410', (path) => {
    expect(archivedRouteKind(path)).toBe('data');
  });

  it.each([
    '/analyze/pingcap/tidb',
    '/analyze/pingcap',
    '/analyze/sitemap.xml',
    '/analyze-user/torvalds',
    '/collections',
    '/collections/open-source-database',
    '/collections/open-source-database/trends',
    '/compare/pingcap/tidb/vitessio/vitess',
    '/explore',
    '/languages/rust',
    '/trending',
    '/trending/ai',
  ])('redirects page %s to the notice', (path) => {
    expect(archivedRouteKind(path)).toBe('page');
  });

  it.each(['/', '/data', '/privacy', '/robots.txt', '/sitemap.xml', '/llms.txt', '/favicon.png', '/img/x.png', '/analyzer', '/apis', '/question'])(
    'serves %s normally',
    (path) => {
      expect(archivedRouteKind(path)).toBeNull();
    },
  );
});
