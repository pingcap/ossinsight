import { getCrossAppHref } from './site-links';
import type { SiteApp } from './types';

/** The day the live OSSInsight service is turned off. Change it here only. */
export const SUNSET_DATE_ISO = '2026-12-04';
export const SUNSET_DATE_LABEL = 'December 4, 2026';
export const SUNSET_ANNOUNCEMENT_PATH = '/blog/ossinsight-is-shutting-down';
/** Midnight Pacific time at the start of the sunset day. */
export const SUNSET_AT_MS = Date.parse('2026-12-04T00:00:00-08:00');

/** True once the sunset day has begun. Call it at request time, not at build time. */
export function isPastSunset(now: number = Date.now()): boolean {
  return now >= SUNSET_AT_MS;
}

/**
 * Site-wide shutdown notice. It sits above the sticky header and scrolls away
 * with the page, so layouts that depend on `--site-header-height` are unaffected.
 */
export function SunsetBanner({ app, archived = false }: { app: SiteApp; archived?: boolean }) {
  const href = getCrossAppHref(app, 'docs', SUNSET_ANNOUNCEMENT_PATH);

  return (
    <div
      role="status"
      className="flex w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 bg-[#ffe895] px-4 py-2 text-center text-[13.6px] leading-5 text-[#1a1a1b]"
    >
      {archived ? (
        <span>
          <strong>OSSInsight shut down on {SUNSET_DATE_LABEL}.</strong>{' '}
          This site is a read-only archive, and its data is being published for download.
        </span>
      ) : (
        <span>
          <strong>OSSInsight shuts down on {SUNSET_DATE_LABEL}.</strong>{' '}
          The site becomes a read-only archive, the API stops, and the dataset will be available to download.
        </span>
      )}
      <a href={href} className="font-semibold underline underline-offset-2">
        Read the announcement
      </a>
    </div>
  );
}
