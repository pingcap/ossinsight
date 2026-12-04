import {auditedDocsGet, cachedDocument} from '@/lib/route-audit';
import { getBlogPosts } from '@/lib/content';

export const dynamic = 'force-dynamic';

const SITE_URL = process.env.SITE_URL || 'https://ossinsight.io';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const documentText = cachedDocument(async () => {
  const posts = await getBlogPosts();

  const items = posts
    .map((post) => {
      const link = escapeXml(`${SITE_URL}/blog/${post.slug}`);
      const pubDate = post.date ? new Date(post.date).toUTCString() : '';

      return `    <item>
      <title>${escapeXml(post.title)}</title>
      <link>${link}</link>
      <description>${escapeXml(post.description)}</description>${pubDate ? `\n      <pubDate>${pubDate}</pubDate>` : ''}
      <guid isPermaLink="true">${link}</guid>
    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>OSSInsight Blog</title>
    <link>${escapeXml(SITE_URL)}/blog</link>
    <description>Technical articles about open-source trends, GitHub data analysis, and OSSInsight updates.</description>
    <language>en-us</language>
    <atom:link href="${escapeXml(SITE_URL)}/blog/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`;
}, 60 * 60 * 1000);

export const GET = auditedDocsGet('/blog/feed.xml', async () => {
  return new Response(await documentText(), {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
    },
  });
});
