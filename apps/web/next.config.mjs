const apiOrigin = process.env.EVENTHALL_API_ORIGIN || 'http://127.0.0.1:4000';

/** @type {import('next').NextConfig} */
const nextConfig = {
  async rewrites() {
    return [
      {
        source: '/api/v1/:path*',
        destination: apiOrigin + '/api/v1/:path*',
      }
    ];
  }
};

export default nextConfig;
