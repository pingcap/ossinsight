import {namedQueryCacheInput} from '@ossinsight/types';
import type {EndpointConfig} from '../config';
import {getDatabaseUrl, getOssInsightDatabase} from '../connection';
import {executeRows} from '../query';
import {APIError, BIG_NUMBER_TYPES} from './utils';

export interface CatalogResult {
  sql: string;
  data: Record<string, any>[];
  types: Record<string, string>;
  requestedAt: string;
  finishedAt: string;
  spent: number;
}

// Interactive reads can populate only this bounded, deployment-local cache.
const recent = new Map<string, {until: number; value: string}>();
const encoder = new TextEncoder();
const maxBytes = 64 * 1024;

async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
}

export async function resultKey(name: string, config: EndpointConfig, template: string, params: Record<string, unknown>) {
  const url = new URL(getDatabaseUrl());
  // mysql2's default collation is UTF8MB4_UNICODE_CI (224). A different named
  // collation has its own key and cannot silently read the default producer's data.
  const charset = url.searchParams.get('charset')?.toUpperCase();
  const collation = charset && charset !== 'UTF8MB4_UNICODE_CI' ? charset : Number(url.searchParams.get('charsetNumber') || 224);
  const host = decodeURIComponent(url.hostname.replace(/^\[|\]$/g, ''));
  const source = [host, Number(url.port || 3306), getOssInsightDatabase(), decodeURIComponent(url.username), collation];
  const input = namedQueryCacheInput(process.env.NODE_ENV || 'development', source, 'query', name, config, template,
    await sha256(JSON.stringify(params)), false);
  const prefix = process.env.QUERY_CACHE_KEY_PREFIX;
  return (prefix ? prefix + ':' : '') + 'ossinsight:query:v3:' + await sha256(input);
}

export function readRecent(key: string): CatalogResult | undefined {
  const entry = recent.get(key);
  if (!entry) return;
  recent.delete(key);
  if (Date.now() >= entry.until) return;
  recent.set(key, entry);
  return JSON.parse(entry.value);
}

export function remember(key: string, value: CatalogResult, hours: number) {
  if (value.data.length > 4096) return;
  const json = JSON.stringify(value);
  if (json.length > maxBytes || encoder.encode(json).length > maxBytes) return;
  if (recent.size >= 128 && !recent.has(key)) recent.delete(recent.keys().next().value!);
  recent.set(key, {value: json, until: Date.now() + Math.min(hours * 3_600_000, 60_000)});
}

// The prefetch worker stores mysql2 field codes. These types cover the public
// refresh-only feeds. Reject unsupported field metadata before returning rows.
const fieldTypes: Record<number, string> = {0: 'DECIMAL', 1: 'TINYINT', 2: 'SMALLINT', 3: 'INT',
  4: 'FLOAT', 5: 'DOUBLE', 8: 'BIGINT', 9: 'MEDIUMINT', 15: 'VARCHAR', 246: 'DECIMAL', 253: 'VARCHAR', 254: 'CHAR'};

export async function readPrefetched(key: string, config: EndpointConfig, signal?: AbortSignal): Promise<CatalogResult> {
  const unavailable = () => new APIError('A prefetched result is unavailable.', 503);
  const table = config.cacheProvider === 'NORMAL_TABLE' ? 'cache' : 'cached_table_cache';
  if (config.cacheProvider && !['NORMAL_TABLE', 'CACHED_TABLE'].includes(config.cacheProvider)) throw unavailable();
  const {rows} = await executeRows(`SELECT cache_value FROM ${table}
    WHERE cache_key = ? AND (expires = -1 OR DATE_ADD(updated_at, INTERVAL expires SECOND) >= NOW())
    AND OCTET_LENGTH(cache_value) <= 1048576 LIMIT 1`, [key], signal);
  const item = rows[0]?.cache_value;
  if (!item || !Array.isArray(item.fields) || !Array.isArray(item.data) || typeof item.sql !== 'string' ||
    typeof item.requestedAt !== 'string' || typeof item.finishedAt !== 'string' || !Number.isFinite(item.spent)) throw unavailable();
  const types: Record<string, string> = Object.create(null);
  for (const field of item.fields) {
    if (!field || typeof field.name !== 'string' || !Object.hasOwn(fieldTypes, field.columnType)) throw unavailable();
    types[field.name] = fieldTypes[field.columnType];
  }
  const fields = Object.entries(types);
  const data = item.data.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw unavailable();
    return Object.fromEntries(fields.map(([name, type]) => {
      if (!Object.hasOwn(row, name)) throw unavailable();
      const value = (row as Record<string, unknown>)[name];
      return [name, value != null && BIG_NUMBER_TYPES.includes(type) ? Number(value) : value];
    }));
  });
  return {data, types, sql: item.sql, requestedAt: item.requestedAt, finishedAt: item.finishedAt, spent: item.spent};
}
