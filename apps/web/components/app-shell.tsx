'use client';

import { useCallback, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { SiteHeader, HeaderAnalyzeSelector, SunsetBanner, type SiteHeaderConfig } from '@repo/site-shell';
import { cn } from '@/lib/utils';
import config from '@/site.config';
import { RealtimeSummary } from '@/components/RealtimeSummary';

// Archive mode keeps only links that still lead somewhere: no search, no live counter.
const ARCHIVE_HEADER_ITEMS: SiteHeaderConfig['items'] = [
  { label: 'Dataset', href: '/data' },
  { label: 'Blog', href: '/blog', forceReload: true },
  { label: 'About', href: '/docs/about', forceReload: true },
  { label: 'GitHub', href: 'https://github.com/pingcap/ossinsight', newTab: true },
  'spacer',
];

export function AppShell({
  children,
  archived = false,
}: {
  children: React.ReactNode;
  archived?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const isHome = pathname === '/';
  const pageBackground = isHome ? '#212122' : '#1a1a1b';

  useEffect(() => {
    document.documentElement.style.backgroundColor = pageBackground;
    document.body.style.backgroundColor = pageBackground;
  }, [pageBackground]);

  const navigateTo = useCallback((url: string) => {
    router.push(url);
  }, [router]);

  return (
    <div
      className={cn(
        'min-h-screen text-foreground',
        isHome ? 'bg-[#212122]' : 'bg-[#1a1a1b]',
      )}
    >
      <SunsetBanner app="web" archived={archived} />
      <SiteHeader
        {...config.header}
        {...(archived ? { items: ARCHIVE_HEADER_ITEMS } : {})}
        className={cn(
          'border-b-0 shadow-none',
          isHome ? 'bg-[#212122]' : 'bg-[#1a1a1b]',
        )}
        style={{ backgroundColor: pageBackground }}
        searchSlot={archived ? undefined : <HeaderAnalyzeSelector navigateTo={navigateTo} />}
      >
        {archived ? null : <RealtimeSummary />}
      </SiteHeader>
      {children}
    </div>
  );
}
