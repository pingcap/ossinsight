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
  assert.deepEqual(nextConfig.images.remotePatterns, []);
  const names = ['img1', 'img2', 'ads-prompts', 'ads-2', 'footer-icon-1', 'footer-icon-2', 'footer-icon-3'];
  assert.deepEqual(nextConfig.images.localPatterns, names.map(name => ({pathname: '/img/explore/' + name + '.png', search: ''})));
  assert.deepEqual(vercel.images.remotePatterns, []);
  assert.deepEqual(vercel.images.qualities, [75]);
  assert.deepEqual(vercel.images.formats, ['image/webp']);
  assert.deepEqual(vercel.images.sizes, [...imageConfigDefault.imageSizes, ...imageConfigDefault.deviceSizes]);
  assert.equal(vercel.images.localPatterns.length, 1);
  const [allowed] = vercel.images.localPatterns;
  assert.equal(allowed.search, '');
  const legacyName = new RegExp(allowed.pathname);
  for (const name of names) {
    const file = '/img/explore/' + name + '.png';
    assert.ok(legacyName.test(file));
    const asset = await readFile(new URL('../../public' + file, import.meta.url));
    assert.equal(asset.subarray(1, 4).toString(), 'PNG');
  }
  assert.equal(legacyName.test('/img/explore/unlisted.png'), false);
  const src = '/img/explore/img1.png';
  const image = React.createElement(ImageModule.default || ImageModule, {src, width: 456, height: 241, alt: 'Preview'});
  const html = renderToStaticMarkup(React.createElement(ImageConfigContext.Provider,
    {value: {...imageConfigDefault, ...nextConfig.images}}, image));
  assert.ok(html.includes('src="' + src + '"'));
  assert.doesNotMatch(html, /\/_next\/image|srcSet=/i);
});
