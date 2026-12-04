import {auditedDocsGet} from '@/lib/route-audit';
import { buildApiDocLLMText } from '@/lib/api-llm-text';
import { getApiDoc } from '@/lib/content';

export const dynamic = 'force-dynamic';

type RouteProps = {
  params: Promise<{
    slug: string;
  }>;
};

export const GET = auditedDocsGet('/llms.mdx/api/[slug]', async (_request: Request, { params }: RouteProps) => {
  const { slug } = await params;
  const page = await getApiDoc(slug);

  if (!page) {
    return new Response('Not Found', { status: 404 });
  }

  return new Response(buildApiDocLLMText(page), {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
    },
  });
});
