import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SUNSET_DATE_LABEL } from '@repo/site-shell/src/sunset-banner';
import { CONTACT_EMAIL, isArchiveMode } from '@/lib/site-mode';

export const metadata: Metadata = {
  title: 'Privacy',
  description: 'How the OSSInsight archive handles personal data after the shutdown.',
  alternates: { canonical: '/privacy' },
};

// Only the archive has its own privacy notice; the live site links to PingCAP's privacy policy.
// proxy.ts answers 404 for this path outside archive mode; the check here is a fallback.
export default function PrivacyPage() {
  if (!isArchiveMode()) notFound();

  return (
    <main className="min-h-[calc(100vh-var(--site-header-height))] bg-[#1a1a1b] text-white">
      <div className="mx-auto w-full max-w-3xl px-6 py-16 text-base leading-relaxed text-white/75">
        <h1 className="text-3xl font-semibold text-white">Privacy</h1>
        <p className="mt-6">
          OSSInsight was shut down on {SUNSET_DATE_LABEL}, and this site is now a read-only archive. You can no longer
          sign in, and the Data Explorer no longer accepts questions.
        </p>

        <h2 className="mt-10 text-xl font-semibold text-white">Accounts and saved questions</h2>
        <p className="mt-4">
          OSSInsight accounts and the questions saved in the Data Explorer are deleted by December 31, 2026. You
          don&apos;t need to do anything.
        </p>

        <h2 className="mt-10 text-xl font-semibold text-white">The published dataset</h2>
        <p className="mt-4">
          The dataset we publish is built from public GitHub event data. It doesn&apos;t include OSSInsight account
          data.
        </p>

        <h2 className="mt-10 text-xl font-semibold text-white">Contact</h2>
        <p className="mt-4">
          Questions or requests about your data: email{' '}
          <a className="underline underline-offset-2" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>. PingCAP&apos;s{' '}
          <a className="underline underline-offset-2" href="https://www.pingcap.com/privacy-policy/" rel="noreferrer noopener" target="_blank">
            privacy policy
          </a>{' '}
          also applies.
        </p>
      </div>
    </main>
  );
}
