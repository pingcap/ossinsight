import { SUNSET_ANNOUNCEMENT_PATH, SUNSET_DATE_LABEL } from '@repo/site-shell/src/sunset-banner';
import { CONTACT_EMAIL, DATA_CUTOFF_LABEL, DATASET_PATH, SOURCE_REPO_URL } from '@/lib/site-mode';

const LINKS: Array<{ title: string; href: string; description: string }> = [
  {
    title: 'Download the data',
    href: DATASET_PATH,
    description: `The GitHub event data behind OSSInsight, up to ${DATA_CUTOFF_LABEL}, is being published as free downloads.`,
  },
  {
    title: 'Read the announcement',
    href: SUNSET_ANNOUNCEMENT_PATH,
    description: 'Why OSSInsight shut down and what happened to the API, the widgets and accounts.',
  },
  {
    title: 'Read the blog',
    href: '/blog',
    description: 'Our analyses of open source trends stay online.',
  },
  {
    title: 'Browse the source code',
    href: SOURCE_REPO_URL,
    description: 'OSSInsight is open source under the Apache 2.0 license.',
  },
];

/** The home page in archive mode. Every retired analytics page redirects here. */
export function ArchiveNotice() {
  return (
    <main className="min-h-[calc(100vh-var(--site-header-height))] bg-[#212122] text-white">
      <div className="mx-auto w-full max-w-3xl px-6 py-20">
        <h1 className="text-3xl font-semibold sm:text-4xl">OSSInsight has shut down</h1>
        <p className="mt-6 text-base leading-relaxed text-white/75">
          OSSInsight was shut down on {SUNSET_DATE_LABEL}. The analysis pages, the Data Explorer and the public API are
          no longer available, so the page you were looking for may have moved here. This site is now a read-only
          archive.
        </p>
        <p className="mt-4 text-base leading-relaxed text-white/75">
          OSSInsight had been running since 2022. Thank you to everyone who used it.
        </p>

        <ul className="mt-10 grid gap-4 sm:grid-cols-2">
          {LINKS.map((link) => (
            <li key={link.href}>
              <a
                href={link.href}
                className="block h-full rounded-lg border border-white/15 px-5 py-4 transition-colors hover:border-[#ffe895]/60"
                {...(link.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer noopener' } : {})}
              >
                <span className="block font-semibold text-[#ffe895]">{link.title}</span>
                <span className="mt-1 block text-sm leading-relaxed text-white/65">{link.description}</span>
              </a>
            </li>
          ))}
        </ul>

        <p className="mt-10 text-sm leading-relaxed text-white/60">
          Accounts and the questions saved in the Data Explorer are deleted by December 31, 2026. See the{' '}
          <a className="underline underline-offset-2" href="/privacy">privacy notice</a>. Questions? Email{' '}
          <a className="underline underline-offset-2" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </div>
    </main>
  );
}
