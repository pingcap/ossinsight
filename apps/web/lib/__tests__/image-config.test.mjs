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
  assert.deepEqual(nextConfig.images.remotePatterns, []);
  const src = '/img/explore/img1.png';
  const asset = await readFile(new URL('../../public' + src, import.meta.url));
  assert.equal(asset.subarray(1, 4).toString(), 'PNG');
  const image = React.createElement(ImageModule.default || ImageModule, {src, width: 456, height: 241, alt: 'Preview'});
  const html = renderToStaticMarkup(React.createElement(ImageConfigContext.Provider,
    {value: {...imageConfigDefault, ...nextConfig.images}}, image));
  assert.ok(html.includes('src="' + src + '"'));
  assert.doesNotMatch(html, /\/_next\/image|srcSet=/i);
});
