export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.VERCEL !== '1') {
    await import('./lib/server/page-audit-node');
  }
}
