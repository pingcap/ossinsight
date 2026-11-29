import gateway from '../vercel.json';

const allRoutes = gateway.headers.find(rule => rule.source === '/(.*)');
if (!allRoutes) throw new Error('Missing gateway response headers');

export const responseHeaders: Record<string, string> = Object.fromEntries(
  allRoutes.headers.map(({key, value}) => [key, value]),
);
