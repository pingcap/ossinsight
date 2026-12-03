import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {unstable_getResponseFromNextConfig} from 'next/experimental/testing/server.js';
import nextConfig from '../../next.config.mjs';

const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
const edgeHeaders = vercel.headers.find(rule => rule.source === '/(.*)').headers;
const expected = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

test('direct Next.js responses and Vercel use the same browser protection headers', async () => {
  for (const path of ['/', '/privacy', '/api/collections', '/docs/about', '/blog', '/_next/static/chunks/app.js']) {
    const response = await unstable_getResponseFromNextConfig({url: 'https://example.test' + path, nextConfig});
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(response.headers.get(key), value, path + ' ' + key);
      assert.equal(edgeHeaders.find(header => header.key === key)?.value, value, key);
    }
    assert.equal(response.headers.has('Content-Security-Policy'), false, path);
  }
});
