import {auditedDocsGet} from '@/lib/route-audit';
import { search } from '@/lib/source';

export const dynamic = 'force-dynamic';
export const GET = auditedDocsGet('/api/search', search.GET);
