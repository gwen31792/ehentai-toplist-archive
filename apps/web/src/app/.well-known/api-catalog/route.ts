import { CATALOG_LINK, LLMS_PATH, OPENAPI_PATH, SITE_ORIGIN, TOPLIST_API_PATHS } from '@/lib/site'

const headers = {
  'Content-Type': 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
  'Link': CATALOG_LINK,
}

export function GET() {
  return Response.json(
    {
      linkset: TOPLIST_API_PATHS.map(path => ({
        'anchor': SITE_ORIGIN + path,
        'service-desc': [{ href: SITE_ORIGIN + OPENAPI_PATH, type: 'application/json' }],
        'service-doc': [{ href: SITE_ORIGIN + LLMS_PATH, type: 'text/plain' }],
      })),
    },
    { headers },
  )
}

// RFC 9727 要求只探测响应头的客户端也能发现目录。
export function HEAD() {
  return new Response(null, { headers })
}
