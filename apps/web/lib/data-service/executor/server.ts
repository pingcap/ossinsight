import { Liquid } from 'liquidjs';
import { DateTime } from 'luxon';
import { EndpointConfig } from '../config';
import { executeRows } from '../query';
import { APIError, applyLegacyQueryParameters, prepareQueryContext } from './utils';
import {readPrefetched, readRecent, remember, resultKey} from './result-cache';

const templateEngine = new Liquid();

export default async function executeEndpoint(name: string, config: EndpointConfig, sqlTemplate: string, params: Record<string, any>, geo?: any, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const queryParams = prepareQueryContext(config, params);
  // Collection visibility and membership can change between two requests.
  const needsLiveCollections = config.params.some(param => param.name === 'collectionId') || /\b(?:collections|collection_items)\b/i.test(sqlTemplate);
  const hours = config.cacheHours ?? 0;
  if (config.onlyFromCache && (needsLiveCollections || hours === 0)) throw new APIError('A prefetched result is unavailable.', 503);
  const key = !needsLiveCollections && (hours > 0 || config.onlyFromCache)
    ? await resultKey(name, config, sqlTemplate, queryParams) : undefined;
  if (config.onlyFromCache) {
    if (!key) throw new APIError('A prefetched result is required.', 503);
    const stored = await readPrefetched(key, config, signal);
    signal?.throwIfAborted();
    return {...stored, params: queryParams, geo};
  }
  if (key) {
    const cached = readRecent(key);
    signal?.throwIfAborted();
    if (cached) return {...cached, params: queryParams, geo};
  }
  const replacedSQL = applyLegacyQueryParameters(config, sqlTemplate, queryParams);
  const sql = await templateEngine.parseAndRender(replacedSQL, queryParams);
  const start = DateTime.now();
  const result = await executeRows(sql, null, signal);
  const end = DateTime.now();
  const value = {sql: result.statement, data: result.rows, types: result.types,
    requestedAt: start.toISO()!, finishedAt: end.toISO()!, spent: end.diff(start).as('seconds')};
  if (key && hours > 0) remember(key, value, hours);
  return {...value, params: queryParams, geo};
}
