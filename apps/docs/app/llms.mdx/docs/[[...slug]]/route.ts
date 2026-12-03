import {auditedDocsGet} from '@/lib/route-audit';
import { getLLMText } from '@/lib/get-llm-text';
import { source } from '@/lib/source';

export const dynamic = 'force-dynamic';

type RouteProps = {
  params: Promise<{
    slug?: string[];
  }>;
};

export const GET = auditedDocsGet('/llms.mdx/docs/[[...slug]]', async (_request: Request, { params }: RouteProps) => {
  const { slug } = await params;
  const page = slug ? source.getPage(slug) : null;

  if (!page) {
    return new Response('Not Found', { status: 404 });
  }

  return new Response(await getLLMText(page), {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
    },
  });
});
