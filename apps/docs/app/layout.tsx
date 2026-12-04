import type { Metadata } from 'next';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { Geist } from 'next/font/google';
import {headers} from 'next/headers';
import { SharedSiteHeader } from '@/components/shared-site-header';
import { isPastSunset, SunsetBanner } from '@repo/site-shell/src/sunset-banner';
import { QueryProvider } from '@/components/query-provider';
import './globals.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-sans' });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || 'https://ossinsight.io'),
  title: {
    default: 'OSS Insight Docs',
    template: '%s | OSS Insight Docs',
  },
  description: 'Blog posts, product guides, and public API documentation for OSS Insight.',
  icons: ['/favicon.png'],
  openGraph: {
    siteName: 'OSS Insight',
    locale: 'en_US',
    type: 'website',
    title: 'OSS Insight Docs',
    description: 'Blog posts, product guides, and public API documentation for OSS Insight.',
  },
  twitter: {
    card: 'summary_large_image',
    creator: '@ossinsight',
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const archived = isPastSunset() || process.env.OSSINSIGHT_SITE_MODE === 'archive';
  return (
    <html
      lang="en"
      className={`${geist.variable} dark`}
      style={{ colorScheme: 'dark' }}
      suppressHydrationWarning
    >
      <head>
        {/* Preconnect hints for Core Web Vitals */}
        <link rel="preconnect" href="https://avatars.githubusercontent.com" />
        <link rel="dns-prefetch" href="https://avatars.githubusercontent.com" />
        <link rel="preconnect" href="https://github.com" />
        <link rel="dns-prefetch" href="https://github.com" />
        <link rel="alternate" type="application/rss+xml" title="OSSInsight Blog" href="/blog/feed.xml" />
      </head>
      <body className="min-h-screen bg-fd-background text-fd-foreground antialiased">
        <QueryProvider>
          <RootProvider
            search={{
              enabled: true,
              // On ossinsight.io only /docs/* and /blog/* reach this app; /api/* goes to the web app.
              options: { api: '/docs/search' },
            }}
            theme={{
              nonce,
              defaultTheme: 'dark',
              enableSystem: false,
              enabled: true,
            }}
          >
            {/* Docs pages render per request, so the banner turns to past tense on the sunset day
                without a redeploy. OSSINSIGHT_SITE_MODE=archive forces it, e.g. on a preview. */}
            <SunsetBanner app="docs" archived={archived} />
            <SharedSiteHeader archived={archived} />
            {children}
          </RootProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
