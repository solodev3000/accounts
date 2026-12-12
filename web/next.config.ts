import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async redirects() {
    // One privacy policy for the website, the accounts and the games.
    return [{ source: '/privacy', destination: 'https://monteworks.com/privacy.html', permanent: false }]
  },
  async headers() {
    return [
      {
        // The login and hand-off pages must never be framed by another site.
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          // No form-action here: the hand-off form ends in a redirect to the game's own address.
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          // HTTPS only from now on. Not for subdomains: other monteworks.com hosts decide for themselves.
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        ],
      },
      {
        // These set the session cookie: never kept by a cache.
        source: '/auth/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      },
      {
        // Other sites import this as an ES module, which browsers only allow with CORS.
        source: '/accounts-sdk.js',
        headers: [
          { key: 'Access-Control-Allow-Origin', value: '*' },
          { key: 'Cache-Control', value: 'public, max-age=3600' },
        ],
      },
    ]
  },
}

export default nextConfig

import('@opennextjs/cloudflare').then(m => m.initOpenNextCloudflareForDev());
