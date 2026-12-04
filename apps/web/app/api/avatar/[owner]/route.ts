import {withRequestAudit} from '@/lib/server/route-audit';
import {isSuppressedLogin} from '@/lib/suppressed-profiles';
import {noStoreHeaders} from '@/lib/data-cache';
import {isGitHubLogin} from '@ossinsight/types';
import {NextRequest, NextResponse} from 'next/server';

export const dynamic = 'force-dynamic';

const avatarTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function imageType(bytes: Buffer): string | undefined {
  if (bytes.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
  if (bytes.toString('hex', 0, 3) === 'ffd8ff') return 'image/jpeg';
  const gif = bytes.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
}

function unavailable(status: number) {
  return new NextResponse(null, {
    status,
    headers: {...noStoreHeaders, 'X-Content-Type-Options': 'nosniff'},
  });
}

async function handleGET(_req: NextRequest, {params}: {params: Promise<{owner: string}>}) {
  const {owner} = await params;
  if (!isGitHubLogin(owner)) return unavailable(400);
  if (isSuppressedLogin(owner)) return unavailable(404);

  try {
    const res = await fetch(`https://github.com/${encodeURIComponent(owner)}.png?size=80`, {
      redirect: 'follow',
      headers: {Accept: avatarTypes.join(', ')},
    });
    if (!res.ok) return unavailable(404);

    const contentType = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (!contentType || !avatarTypes.includes(contentType)) {
      await res.body?.cancel();
      return unavailable(502);
    }
    const body = await res.arrayBuffer();
    const type = imageType(Buffer.from(body));
    if (!type || type !== contentType) return unavailable(502);

    return new NextResponse(body, {
      headers: {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        ...noStoreHeaders,
      },
    });
  } catch {
    return unavailable(502);
  }
}

export const GET = withRequestAudit('GET /api/avatar/[owner]', handleGET);
