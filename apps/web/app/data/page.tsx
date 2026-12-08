import type { Metadata } from 'next';
import { SUNSET_ANNOUNCEMENT_PATH, SUNSET_DATE_LABEL } from '@repo/site-shell/src/sunset-banner';
import { CONTACT_EMAIL, DATA_CUTOFF_LABEL, DATASET_HUB_URL, isArchiveMode } from '@/lib/site-mode';

export const metadata: Metadata = {
  title: 'Download the OSSInsight dataset',
  description:
    'The data behind OSSInsight, up to November 30, 2026, as Parquet files that anyone can download from Hugging Face.',
  alternates: { canonical: '/data' },
};

type Dataset = {
  name: string;
  repo: string;
  archiveItem: string;
  contents: string;
  size: string;
};

const DATASETS: Dataset[] = [
  {
    name: 'GitHub events',
    repo: 'ossinsight/github-events',
    archiveItem: 'ossinsight-github-events',
    contents:
      'The event history OSSInsight analyzed: 12.2 billion public GitHub events up to November 30, 2026, one directory per event type and one file per month.',
    size: '303 GB',
  },
  {
    name: 'Repositories',
    repo: 'ossinsight/github-repos',
    archiveItem: 'ossinsight-github-repos',
    contents:
      'Metadata for 577.8 million repositories (owner, description, language, license, stars, forks and dates), with the languages and topics of each repository.',
    size: '33 GB',
  },
  {
    name: 'Collections and aggregates',
    repo: 'ossinsight/ossinsight-aggregates',
    archiveItem: 'ossinsight-aggregates',
    contents:
      'The curated collections and the precomputed tables behind rankings and trends, such as daily repository activity, pull requests, issues, participants and countries.',
    size: '8.4 GB',
  },
  {
    name: 'GitHub users (reduced)',
    repo: 'ossinsight/github-users',
    archiveItem: 'ossinsight-github-users',
    contents:
      '228.7 million GitHub accounts with login, account type, bot flag, country, and repository and follower counts. Names, email addresses, companies and locations are not included.',
    size: '2.7 GB',
  },
];

const linkClass = 'underline underline-offset-2';

export default function DataPage() {
  const archived = isArchiveMode();
  return (
    <main className="min-h-[calc(100vh-var(--site-header-height))] bg-[#1a1a1b] text-white">
      <div className="mx-auto w-full max-w-3xl px-6 py-16">
        <h1 className="text-3xl font-semibold">Download the OSSInsight dataset</h1>
        <p className="mt-4 text-base leading-relaxed text-white/70">
          {archived ? `OSSInsight shut down on ${SUNSET_DATE_LABEL}.` : `OSSInsight shuts down on ${SUNSET_DATE_LABEL}.`}{' '}
          The data behind it, up to {DATA_CUTOFF_LABEL}, is published as Parquet files that anyone can download from{' '}
          <a className={linkClass} href={DATASET_HUB_URL} rel="noreferrer noopener" target="_blank">
            OSSInsight on Hugging Face
          </a>
          , with a mirror on the Internet Archive. Each dataset page describes the schema, the time range and the known
          gaps in the data.
        </p>

        <h2 className="mt-12 text-xl font-semibold">Datasets</h2>
        <table className="mt-4 w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-white/15 text-white/60">
              <th className="py-2 pr-6 font-medium">Data</th>
              <th className="py-2 pr-6 font-medium">Contents</th>
              <th className="py-2 font-medium">Size</th>
            </tr>
          </thead>
          <tbody>
            {DATASETS.map((dataset) => (
              <tr key={dataset.repo} className="border-b border-white/10 align-top">
                <td className="py-3 pr-6">
                  <a
                    className={`${linkClass} font-medium`}
                    href={`https://huggingface.co/datasets/${dataset.repo}`}
                    rel="noreferrer noopener"
                    target="_blank"
                  >
                    {dataset.name}
                  </a>
                  <div className="mt-1 text-xs text-white/50">
                    <a
                      className={linkClass}
                      href={`https://archive.org/details/${dataset.archiveItem}`}
                      rel="noreferrer noopener"
                      target="_blank"
                    >
                      Internet Archive mirror
                    </a>
                  </div>
                </td>
                <td className="py-3 pr-6 text-white/70">{dataset.contents}</td>
                <td className="whitespace-nowrap py-3 text-white/70">{dataset.size}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-4 text-sm leading-relaxed text-white/60">
          The data is available under the{' '}
          <a className={linkClass} href="https://opendatacommons.org/licenses/by/1-0/" rel="noreferrer noopener" target="_blank">
            Open Data Commons Attribution License (ODC-BY) 1.0
          </a>
          . OSSInsight account data is not part of the dataset, and the data of GitHub accounts that asked to be removed
          is excluded. To have your account removed, email{' '}
          <a className={linkClass} href={`mailto:${CONTACT_EMAIL}`}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>

        <h2 className="mt-12 text-xl font-semibold">Known gaps</h2>
        <p className="mt-4 text-sm leading-relaxed text-white/70">
          Event data after May 24, 2025 is incomplete, because GitHub changed its public events feed. Event counts from
          after that date are lower bounds. The GitHub events dataset page lists each change and its effect on the data.
        </p>

        <h2 className="mt-12 text-xl font-semibold">Need the raw events?</h2>
        <p className="mt-4 text-sm leading-relaxed text-white/70">
          OSSInsight is built on{' '}
          <a className={linkClass} href="https://www.gharchive.org/" rel="noreferrer noopener" target="_blank">
            GH Archive
          </a>
          , which has the full event payloads and remains available.
        </p>

        <p className="mt-12 text-sm text-white/60">
          <a className={linkClass} href={SUNSET_ANNOUNCEMENT_PATH}>
            Read the shutdown announcement
          </a>
        </p>
      </div>
    </main>
  );
}
