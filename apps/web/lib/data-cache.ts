export const noStoreHeaders = {
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
  'Vercel-CDN-Cache-Control': 'no-store',
};

export function isGitHubDataPath(pathname: string): boolean {
  return pathname === '/gh' || pathname.startsWith('/gh/');
}
