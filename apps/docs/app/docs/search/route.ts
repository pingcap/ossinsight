import {auditedDocsGet} from '@/lib/route-audit';
import { search } from '@/lib/source';

// The search dialog calls this path: on ossinsight.io only /docs/* and /blog/* are routed to the docs
// app, so /api/search there reaches the web app instead.
export const dynamic = 'force-dynamic';
export const GET = auditedDocsGet('/docs/search', search.GET);
