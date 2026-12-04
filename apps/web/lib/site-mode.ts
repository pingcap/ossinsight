/**
 * Archive mode: what ossinsight.io becomes after the live service shuts down on December 4, 2026.
 *
 * Set OSSINSIGHT_SITE_MODE=archive on the Vercel project and redeploy (Vercel applies environment
 * changes only to new deployments). With the variable unset the site behaves as before.
 *
 * In archive mode the analytics pages redirect to the home page, which shows the archive notice;
 * data routes answer 410 Gone, so no request reaches the database or an LLM; analytics scripts,
 * header search and the live event counter are not loaded. The blog and docs are served by the
 * separate docs deployment and are not affected.
 */
export function isArchiveMode(env: Partial<Record<string, string | undefined>> = process.env): boolean {
  return env.OSSINSIGHT_SITE_MODE === 'archive';
}

export const DATA_CUTOFF_LABEL = 'November 30, 2026';
export const DATASET_PATH = '/data';
export const DATASET_HUB_URL = 'https://huggingface.co/ossinsight';
export const SOURCE_REPO_URL = 'https://github.com/pingcap/ossinsight';
export const CONTACT_EMAIL = 'team@ossinsight.io';

export const ARCHIVED_ENDPOINT_MESSAGE =
  'OSSInsight was shut down on December 4, 2026, and this endpoint is no longer available. ' +
  'The data is available for download at https://ossinsight.io/data.';

/** /llms.txt and /llms-full.txt in archive mode. */
export const ARCHIVED_LLMS_TXT = `# OSSInsight (archived)

> OSSInsight was shut down on December 4, 2026. The analysis pages, the Data Explorer and the public API (api.ossinsight.io) are no longer available.

- Dataset: GitHub event data up to ${DATA_CUTOFF_LABEL}, published as Parquet files: https://ossinsight.io${DATASET_PATH} (${DATASET_HUB_URL})
- Shutdown announcement: https://ossinsight.io/blog/ossinsight-is-shutting-down
- Blog: https://ossinsight.io/blog
- Source code (Apache 2.0): ${SOURCE_REPO_URL}
- Contact: ${CONTACT_EMAIL}
`;

// Data routes: route handlers that query the database or call an LLM.
const DATA_PREFIXES = ['/api', '/q', '/gh', '/collections/api', '/trending/ai/api'];

// Pages that render live analytics. Wikipedia and READMEs link to /analyze and /collections,
// so these redirect to the archive notice instead of returning an error.
const PAGE_PREFIXES = ['/analyze', '/analyze-user', '/collections', '/compare', '/explore', '/languages', '/trending'];

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Pages that exist only in archive mode; the live site answers 404 for them. */
export function isArchiveOnlyPath(pathname: string): boolean {
  return pathname === '/privacy';
}

/** How archive mode answers a path: `data` → 410 JSON, `page` → redirect to the notice, null → serve normally. */
export function archivedRouteKind(pathname: string): 'data' | 'page' | null {
  if (DATA_PREFIXES.some((prefix) => under(pathname, prefix))) return 'data';
  if (PAGE_PREFIXES.some((prefix) => under(pathname, prefix))) return 'page';
  return null;
}
