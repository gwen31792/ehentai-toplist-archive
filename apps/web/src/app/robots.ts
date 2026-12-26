import { CONTENT_SIGNAL, SITE_ORIGIN } from '@/lib/site'

import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', other: { 'Content-Signal': CONTENT_SIGNAL } },
    sitemap: `${SITE_ORIGIN}/sitemap.xml`,
  }
}
