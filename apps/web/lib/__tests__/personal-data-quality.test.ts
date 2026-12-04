import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import UserAnalyzeContent from '../../app/analyze-user/[login]/content';
import {DEGRADED_TAINTED_QUERIES, STAR_DATA_INCIDENT} from '../data-quality';

const rows: Record<string, unknown[]> = {
  'personal-languages': [{language: 'Go', percentage: 1}],
  'personal-contributions-for-repos': [{repo_name: 'test/project', type: 'pushes', cnt: 1}],
};
let marked: string | undefined;
jest.mock('pretty-ms', () => (milliseconds: number) => String(milliseconds));
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQuery: ({queryKey}: {queryKey: string[]}) => ({
    isLoading: false,
    data: {
      query: queryKey[1],
      data: rows[queryKey[1]] ?? [],
      data_quality: queryKey[1] === marked ? {status: 'degraded'} : undefined,
    },
  }),
}));
jest.mock('../../components/Scrollspy/ScrollspyContext', () => ({useScrollspyContext: () => ({})}));
// Only the chart canvas is client-rendered. Render its actual heading and quality label here.
jest.mock('next/dynamic', () => () => () => null);

afterEach(() => { marked = undefined; jest.restoreAllMocks(); });

test.each([true, false])('personal counters and charts follow the incident setting (%s)', active => {
  jest.replaceProperty(STAR_DATA_INCIDENT, 'active', active);
  const html = renderToStaticMarkup(createElement(UserAnalyzeContent));
  expect(html.includes('counts on this dashboard are lower bounds')).toBe(active);
  expect((html.match(/Incomplete event coverage/g) ?? [])).toHaveLength(active ? 12 : 0);
  expect(html).toContain('Starred repos');
});

test.each([...DEGRADED_TAINTED_QUERIES].filter(name => name.startsWith('personal-')))(
  'an API marker labels its own result when the client incident is inactive (%s)', query => {
    jest.replaceProperty(STAR_DATA_INCIDENT, 'active', false);
    marked = query;
    const html = renderToStaticMarkup(createElement(UserAnalyzeContent));
    expect(html.includes('counts on this dashboard are lower bounds')).toBe(query === 'personal-overview');
    expect((html.match(/Incomplete event coverage/g) ?? [])).toHaveLength(query === 'personal-overview' ? 0 : 1);
  },
);
