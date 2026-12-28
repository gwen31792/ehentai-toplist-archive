import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare'
import createNextIntlPlugin from 'next-intl/plugin'

import { CONTENT_SIGNAL, DISCOVERY_LINKS, TOPLIST_API_PATHS } from './src/lib/site.ts'

import type { NextConfig } from 'next'

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts')

const nextConfig: NextConfig = {
  // API 不经过语言中间件，单独为它提供查询说明入口。
  async headers() {
    return [
      { source: '/:path*', headers: [{ key: 'Content-Signal', value: CONTENT_SIGNAL }] },
      ...TOPLIST_API_PATHS.map(source => ({ source, headers: [{ key: 'Link', value: DISCOVERY_LINKS }] })),
    ]
  },
  // 短时间内切回同一榜单时复用页面，避免再次请求服务端组件。
  experimental: {
    staleTimes: { dynamic: 5 * 60 },
  },
  images: {
    // 跳转目标不会重新匹配 remotePatterns，封面必须由允许的地址直接返回。
    maximumRedirects: 0,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'ehgt.org',
        port: '',
      },
    ],
  },
  reactCompiler: true,
}

export default withNextIntl(nextConfig)

if (process.env.NODE_ENV === 'development') {
  initOpenNextCloudflareForDev()
}
