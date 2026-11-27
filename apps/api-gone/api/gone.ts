import type { IncomingMessage, ServerResponse } from 'node:http';
import { respond } from '../lib/gone';

// vercel.json routes every path and method here.
export default function handler(req: IncomingMessage, res: ServerResponse) {
  const isPreflight = typeof req.headers['access-control-request-method'] === 'string';
  const { status, headers, body } = respond(req.method ?? 'GET', isPreflight);
  res.writeHead(status, headers);
  res.end(body ?? undefined);
}
