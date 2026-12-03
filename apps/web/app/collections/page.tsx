import {
  getHotCollections,
  listCollectionPreviewRepos,
  listCollections,
  normalizeCollectionSort,
  searchCollections,
} from '@/lib/server/internal-api';
import {normalizeSearchKeyword} from '@/lib/server/search-keyword';
import type { Metadata } from 'next';
import { BreadcrumbListJsonLd, ItemListJsonLd } from '@/components/json-ld';
import { toCollectionSlug } from '@/lib/collections';
import { CollectionsList } from './content';
import type { Collection } from '@/utils/api';
import ShareButtons from '@/components/ShareButtons';

export const metadata: Metadata = {
  title: 'Open Source Collections — AI Agent Frameworks, GitHub Trending & More',
  description: 'Browse curated collections of trending GitHub repositories: AI agent frameworks, LLM tools, open source databases, web frameworks, and more. Monthly rankings with historical trends since 2011.',
  keywords: [
    'open source collections', 'GitHub trending', 'AI agent frameworks',
    'LLM tools', 'open source repositories', 'GitHub rankings',
    'trending repositories 2026', 'open source projects',
  ],
  alternates: {
    // Canonical strips query params (page, sort, q) to avoid duplicate content
    canonical: '/collections',
  },
  openGraph: {
    title: 'Open Source Collections — AI Agent Frameworks, GitHub Trending & More | OSSInsight',
    description: 'Browse curated collections of trending GitHub repositories: AI agent frameworks, LLM tools, open source databases, web frameworks, and more.',
  },
  twitter: {
    title: 'Open Source Collections — AI Agent Frameworks, GitHub Trending & More | OSSInsight',
    description: 'Browse curated collections of trending GitHub repositories: AI agent frameworks, LLM tools, open source databases, web frameworks, and more.',
    card: 'summary_large_image',
  },
  robots: {
    index: true,
    follow: true,
  },
};

export const revalidate = 3600;

type PageSearchParams = {
  page?: string | string[];
  pageSize?: string | string[];
  q?: string | string[];
  keyword?: string | string[];
  sort?: string | string[];
};

function getSingleSearchParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default async function CollectionsPage({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>;
}) {
  const resolvedSearchParams = await searchParams;
  const keyword = getSingleSearchParam(resolvedSearchParams.q) ?? getSingleSearchParam(resolvedSearchParams.keyword) ?? '';
  if (normalizeSearchKeyword(keyword, 'collection') === null) {
    return (
      <section className="mx-auto max-w-xl px-6 py-12" aria-labelledby="collection-search-title">
        <h1 id="collection-search-title" className="mb-4 text-2xl font-semibold">Search collections</h1>
        <form action="/collections" method="get" className="flex flex-wrap items-center gap-2">
          <label htmlFor="collection-search">Collection name</label>
          <input id="collection-search" name="q" className="rounded border px-2 py-1" maxLength={100} aria-describedby="collection-search-error" />
          <button type="submit" className="rounded border px-3 py-1">Search</button>
        </form>
        <p id="collection-search-error" className="mt-3 text-sm">Enter up to 100 characters, starting with a letter or number. You can also use spaces, periods, underscores, slashes, hyphens, ampersands and parentheses.</p>
      </section>
    );
  }
  const sortParam = getSingleSearchParam(resolvedSearchParams.sort);
  const sort = sortParam ? normalizeCollectionSort(sortParam) : 'recent';
  const page = getSingleSearchParam(resolvedSearchParams.page) ?? '1';
  const pageSize = getSingleSearchParam(resolvedSearchParams.pageSize) ?? '12';

  const [result, hotCollections, allCollections] = await Promise.all([
    searchCollections({
      keyword,
      sort,
      page,
      pageSize,
    }),
    // recent-hot-collections is blocked while the star-data incident is
    // active (its ranks come from WatchEvent counts); fall back to the
    // stock-star preview repos instead of failing the page.
    getHotCollections().catch(() => null),
    listCollections() as Promise<Collection[]>,
  ]);

  const previewItems = await listCollectionPreviewRepos(result.data.map((collection) => collection.id));
  const normalizedPreviewItems = previewItems.map((item) => {
    const collection = result.data.find((entry) => entry.id === item.collection_id);

    return {
      id: item.collection_id,
      name: collection?.name ?? '',
      visits: 0,
      repos: item.repo_count,
      rank: item.repo_rank,
      rank_changes: 0,
      repo_name: item.repo_name,
      repo_id: item.repo_id,
    };
  });

  return (
    <>
      <BreadcrumbListJsonLd items={[
        { name: 'Home', url: '/' },
        { name: 'Collections' },
      ]} />
      <ItemListJsonLd
        name="OSSInsight Collections"
        items={allCollections.map((c) => ({
          name: c.name,
          url: `https://ossinsight.io/collections/${toCollectionSlug(c.name)}`,
        }))}
      />
      <div className="sr-only">
        <h1>Open Source Repository Collections — OSSInsight</h1>
        <p>
          Browse {allCollections.length}+ curated collections of GitHub repositories grouped by technology domain.
          Each collection ranks repositories by stars, pull requests, issues, and contributors,
          with month-to-month comparisons and year-to-year historical trends since 2011.
        </p>
        <ul>
          {allCollections.slice(0, 50).map((c) => (
            <li key={c.id}>{c.name}</li>
          ))}
        </ul>
      </div>
      <CollectionsList
        collections={result.data}
        allCollections={allCollections}
        hotItems={hotCollections?.data ?? []}
        previewItems={normalizedPreviewItems}
        keyword={result.keyword}
        sort={result.sort}
        pagination={result.pagination}
      />
      <ShareButtons url="/collections" title="Explore Open Source Collections on OSSInsight" />
    </>
  );
}
