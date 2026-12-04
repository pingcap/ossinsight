'use client';

import { SiteHeader, RealtimeSummary, HeaderAnalyzeSelector, createAppHeaderConfig, createArchiveHeaderItems, getCrossAppHref } from '@repo/site-shell';
import { usePathname } from 'next/navigation';
import { useCallback } from 'react';
import clsx from 'clsx';

const headerConfig = createAppHeaderConfig('docs');
// After the shutdown: the same menu as the archive pages, without search or the live counter,
// whose data routes answer 410.
const archiveHeaderItems = createArchiveHeaderItems('docs');
const webOrigin = getCrossAppHref('docs', 'web', '');
const webApiBase = `${webOrigin}/api/q`;
const ghApiBase = `${webOrigin}`;

export function SharedSiteHeader({ archived = false }: { archived?: boolean }) {
  const pathname = usePathname();
  const isDocsHome = pathname === '/';
  const backgroundColor = isDocsHome ? '#212122' : '#1a1a1b';

  const navigateTo = useCallback((url: string) => {
    window.location.href = `${webOrigin}${url}`;
  }, []);

  return (
    <SiteHeader
      {...headerConfig}
      {...(archived ? { items: archiveHeaderItems } : {})}
      className={clsx(
        'border-b-0 shadow-none',
        isDocsHome ? 'bg-[#212122]' : 'bg-[#1a1a1b]',
      )}
      style={{ backgroundColor }}
      searchSlot={archived ? undefined : <HeaderAnalyzeSelector apiBase={ghApiBase} navigateTo={navigateTo} />}
      menuAlwaysVisible={archived}
    >
      {archived ? null : <RealtimeSummary apiBase={webApiBase} />}
    </SiteHeader>
  );
}
