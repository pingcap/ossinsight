import createMDX from "@next/mdx";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import path from "path";

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgrOptions = {
  ref: true,
  svgo: false,
  replaceAttrValues: {fill: 'currentColor'},
};

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Disable trailing slashes — canonical URLs have no trailing slash.
  // Vercel will redirect /path/ → /path automatically when this is false (default).
  trailingSlash: false,
  outputFileTracingRoot: path.join(__dirname, '../../'),
  transpilePackages: ['@repo/site-shell'],
  typescript: {
    ignoreBuildErrors: true,
  },
  async headers() {
    return [{source: '/:path*', headers: [
      {key: 'X-Content-Type-Options', value: 'nosniff'},
      {key: 'X-Frame-Options', value: 'DENY'},
      {key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin'},
    ]}];
  },
  async redirects() {
    return []
  },
  async rewrites() {
    // Local dev: proxy to docs dev server
    if (process.env.NODE_ENV === 'development') {
      const docsOrigin = process.env.DOCS_ORIGIN || 'http://127.0.0.1:3002';
      return {
        beforeFiles: [
          { source: '/blog', destination: `${docsOrigin}/blog` },
          { source: '/blog/:path*', destination: `${docsOrigin}/blog/:path*` },
          { source: '/docs', destination: `${docsOrigin}/docs` },
          { source: '/docs/:path*', destination: `${docsOrigin}/docs/:path*` },
        ],
      };
    }
    // Production: handled by vercel.json rewrites
    return [];
  },
  pageExtensions: ['ts', 'tsx', 'mdx'],
  serverExternalPackages: ['@napi-rs/canvas', '@resvg/resvg-js'],
  turbopack: {
    resolveAlias: {
      '@tanstack/react-query': './node_modules/@tanstack/react-query',
    },
    rules: {
      '*.svg': {
        loaders: [{loader: '@svgr/webpack', options: svgrOptions}],
        as: '*.js',
      },
      '*.sql': {
        loaders: ['raw-loader'],
        as: '*.js',
      },
    },
  },
  webpack: (config, { isServer }) => {
    config.module.rules.push({
      test: /\.svg$/,
      use: [{loader: require.resolve('@svgr/webpack'), options: svgrOptions}],
    });
    config.module.rules.push({
        test: /\.sql$/,
        use: 'raw-loader',
    })
    config.externals.push('@napi-rs/canvas')

    // Ensure shared packages use the same @tanstack/react-query instance as the app
    config.resolve.alias = {
      ...config.resolve.alias,
      '@tanstack/react-query': path.resolve(__dirname, 'node_modules/@tanstack/react-query'),
    };

    return config;
  },
  images: {
    dangerouslyAllowSVG: false,
    contentSecurityPolicy: "default-src 'none'; script-src 'none'; sandbox;",
    // The UI renders packaged artwork directly. The server has no remote image sources.
    unoptimized: true,
    localPatterns: ['img1', 'img2', 'ads-prompts', 'ads-2', 'footer-icon-1', 'footer-icon-2', 'footer-icon-3']
      .map(name => ({pathname: '/img/explore/' + name + '.png', search: ''})),
    remotePatterns: [],
  },
}


const withMDX = createMDX({
  options: {
    remarkPlugins: []
  }
});

export default withMDX(nextConfig);
