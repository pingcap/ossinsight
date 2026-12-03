import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ContributorsSection} from '../../app/analyze/(repo)/[owner]/[repo]/_sections/contributors';
import {NextRequest} from 'next/server';
import {GET as publicQuery} from '../../app/q/[...query]/route';
import {GET as apiQuery} from '../../app/api/q/[...query]/route';
import {GET as apiQueries} from '../../app/api/queries/[...query]/route';
import {STAR_DATA_INCIDENT} from '../data-quality';
import {getWidgetDataQuality} from '../widget-data-quality';

jest.mock('../../components/Analyze/context', () => ({useAnalyzeContext: () => ({repoId: 42})}));
jest.mock('../../components/Scrollspy/ScrollspyContext', () => ({useScrollspyContext: () => ({})}));
jest.mock('../../utils/useRemoteData', () => ({useRemoteData: () => ({data: {data: []}, loading: false})}));

jest.mock('../data-service/endpoints/analyze-people-code-contribution-rank/template.sql', () => 'SELECT 1');
jest.mock('../data-service/endpoints/analyze-commits-time-distribution/template.sql', () => 'SELECT 1');
jest.mock('../data-service', () => ({
  ...jest.requireActual('../data-service'),
  executeEndpoint: async () => ({data: [{events: 3}], types: {events: 'number'}}),
}));

afterEach(() => jest.restoreAllMocks());

test.each([true, false])('push query aliases and the time-distribution widget follow the incident switch (%s)', async active => {
  jest.replaceProperty(STAR_DATA_INCIDENT, 'active', active);
  const markup = renderToStaticMarkup(createElement(ContributorsSection));
  expect(markup.includes('Missing events can change the order')).toBe(active);
  const widget = '@ossinsight/widget-analyze-repo-commits-time-distribution';
  expect(getWidgetDataQuality(widget)).toBe(active ? 'tainted' : 'ok');
  for (const query of ['analyze-people-code-contribution-rank', 'analyze-commits-time-distribution']) {
    const search = query === 'analyze-people-code-contribution-rank' ? '?repoId=42&excludeBots=true' : '?repoId=42';
    for (const [prefix, handler] of [['q', publicQuery], ['api/q', apiQuery], ['api/queries', apiQueries]] as const) {
      const response = await handler(new NextRequest('https://example.test/' + prefix + '/' + query + search),
        {params: Promise.resolve({query})});
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.data).toEqual([{events: 3}]);
      if (active) {
        expect(body.data_quality.status).toBe('degraded');
        expect(response.headers.get('warning')).toContain('lower bounds');
      } else {
        expect(body).not.toHaveProperty('data_quality');
        expect(response.headers.has('warning')).toBe(false);
      }
    }
  }
});
