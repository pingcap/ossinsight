import type { Metadata } from 'next';
import { HomeContent } from './home-content';
import { FAQPageJsonLd, SiteApplicationJsonLd, WebPageJsonLd } from '@/components/json-ld';
import { FAQ_ITEMS } from './faq-data';
import ShareButtons from '@/components/ShareButtons';
import AIHomeContent from './ai-home-content';
import { getCategoryData, getTrendingForTreemap } from './ai-home-data';
import { isStarRankingDegraded } from '@/lib/data-quality';
import { isArchiveMode } from '@/lib/site-mode';
import { ArchiveNotice } from './archive-notice';

// Rendered per request: the AI treemap/category data is fetched server-side from
// TiDB, and prerendering it at build time bakes in whatever the build host could
// reach. Matches the treatment the analyze routes got in 06e1ff5.
export const dynamic = 'force-dynamic';

const LIVE_METADATA: Metadata = {
  title: {
    absolute: 'OSSInsight — AI Agent Analytics & Open Source GitHub Intelligence',
  },
  description: 'Track AI agent frameworks, LLM tools, MCP servers & 10B+ GitHub events. Compare repos, discover trending projects, and get real-time open source intelligence. Free & open source.',
  keywords: [
    'open source analytics', 'GitHub insights', 'AI agent frameworks',
    'trending repositories', 'repository comparison', 'developer analytics',
    'AI coding tools', 'MCP servers', 'LLM frameworks', 'open source AI',
    'RAG frameworks', 'open source intelligence',
  ],
  openGraph: {
    title: 'OSSInsight — AI Agent Analytics & Open Source GitHub Intelligence',
    description: 'Track AI agent frameworks, LLM tools, MCP servers & 10B+ GitHub events. Compare repos, discover trending projects, and get real-time open source intelligence.',
    images: [{ url: '/seo-widgets-homepage.jpeg', width: 1200, height: 630, alt: 'OSSInsight — AI Agent Analytics & Open Source GitHub Intelligence' }],
  },
  twitter: {
    title: 'OSSInsight — AI Agent Analytics & Open Source GitHub Intelligence',
    description: 'Track AI agent frameworks, LLM tools, MCP servers & 10B+ GitHub events.',
    card: 'summary_large_image',
    images: ['/seo-widgets-homepage.jpeg'],
  },
};

const ARCHIVE_METADATA: Metadata = {
  title: { absolute: 'OSSInsight has shut down' },
  description: 'OSSInsight was shut down on December 4, 2026. Its GitHub event data is being published as free downloads.',
};

export async function generateMetadata(): Promise<Metadata> {
  return isArchiveMode() ? ARCHIVE_METADATA : LIVE_METADATA;
}

export default async function HomePage() {
  if (isArchiveMode()) return <ArchiveNotice />;

  // While star data is degraded the treemap is not rendered, so skip the
  // ~10 WatchEvent-derived queries that would feed it.
  const degraded = isStarRankingDegraded();
  const [categories, trendingRepos] = degraded
    ? [[], []]
    : await Promise.all([getCategoryData(), getTrendingForTreemap()]);

  return (
    <>
      <WebPageJsonLd />
      <SiteApplicationJsonLd />
      <FAQPageJsonLd items={FAQ_ITEMS} />
      <div className="sr-only">
        <h1>OSSInsight — Open Source Software Insight</h1>
        <p>
          OSSInsight is a free analytics platform that tracks over 10 billion GitHub events in real time.
          It provides deep insights into open source repositories, developers, and organizations — including
          stars, commits, pull requests, issues, contributors, and community health metrics.
        </p>
      </div>
      <HomeContent
        aiSection={
          <AIHomeContent
            categories={categories}
            trendingRepos={trendingRepos}
          />
        }
      />
      <ShareButtons url="/" title="OSSInsight — AI Open Source Intelligence" />
    </>
  );
}
