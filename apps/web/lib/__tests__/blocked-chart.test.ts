import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ChartTemplate from '../../components/Analyze/Section/Chart';
import RepoChart from '../../components/Analyze/Section/RepoChart';
import { getWidgetDataQuality } from '../widget-data-quality';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';

jest.mock('../charts-core/utils/context', () => ({ createVisualizationContext: jest.fn(), createWidgetContext: jest.fn() }));
jest.mock('../widget-data-quality', () => ({ getWidgetDataQuality: jest.fn() }));
jest.mock('@tanstack/react-query', () => ({ ...jest.requireActual('@tanstack/react-query'), useQuery: jest.fn() }));
jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useSearchParams: jest.fn() }));

test('blocked org and repo rankings show the incident notice before mounting a chart', () => {
  jest.mocked(getWidgetDataQuality).mockReturnValue('blocked');
  const props = { name: 'fixture-widget', title: 'Ranking', visualizer: jest.fn() };
  const charts = [
    React.createElement(ChartTemplate, props),
    React.createElement(RepoChart, { ...props, repoId: 42, repoName: "example/repo" }),
  ];
  for (const chart of charts) {
    const html = renderToStaticMarkup(chart);
    expect(html).toContain('Ranking');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('No activity');
  }
  expect(useQuery).not.toHaveBeenCalled();
  expect(useSearchParams).not.toHaveBeenCalled();
  expect(props.visualizer).not.toHaveBeenCalled();
});
