import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ImageModule from 'next/image.js';
import {ImageConfigContext} from 'next/dist/shared/lib/image-config-context.shared-runtime.js';
import {imageConfigDefault} from 'next/dist/shared/lib/image-config.js';
import nextConfig from '../../next.config.mjs';

test('the web app serves its packaged artwork directly', async () => {
  assert.equal(nextConfig.images.unoptimized, true);
  const vercel = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  for (const config of [nextConfig.images, vercel.images]) {
    assert.deepEqual(config.remotePatterns, []);
    assert.deepEqual(config.localPatterns, []);
  }
  const redirect = vercel.routes.find(rule => new RegExp(rule.src).test('/_next/image'));
  assert.equal(redirect.status, 307);
  assert.equal(redirect.has[0].key, 'url');
  const legacyName = new RegExp(redirect.has[0].value);
  for (const name of ['img1', 'img2', 'ads-prompts', 'ads-2', 'footer-icon-1', 'footer-icon-2', 'footer-icon-3']) {
    const path = '/img/explore/' + name + '.png';
    assert.equal(legacyName.exec(path)?.groups?.artwork, name);
    assert.equal(redirect.headers.Location.replace('$artwork', name), path);
  }
  assert.equal(legacyName.test('/img/unlisted.png'), false);
  const src = '/img/explore/img1.png';
  const asset = await readFile(new URL('../../public' + src, import.meta.url));
  assert.equal(asset.subarray(1, 4).toString(), 'PNG');
  const image = React.createElement(ImageModule.default || ImageModule, {src, width: 456, height: 241, alt: 'Preview'});
  const html = renderToStaticMarkup(React.createElement(ImageConfigContext.Provider,
    {value: {...imageConfigDefault, ...nextConfig.images}}, image));
  assert.ok(html.includes('src="' + src + '"'));
  assert.doesNotMatch(html, /\/_next\/image|srcSet=/i);
});
