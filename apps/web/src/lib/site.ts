export const SITE_ORIGIN = 'https://ehentai-toplist-archive.com'
export const CONTENT_SIGNAL = 'search=yes, ai-input=yes, ai-train=yes'
export const TOPLIST_API_PATH = '/api/v1/toplist'
export const TOPLIST_OPTIONS_PATH = `${TOPLIST_API_PATH}/options`
export const TOPLIST_API_PATHS = [TOPLIST_API_PATH, TOPLIST_OPTIONS_PATH]
export const OPENAPI_PATH = '/openapi.json'
export const LLMS_PATH = '/llms.txt'
export const CATALOG_PATH = '/.well-known/api-catalog'
export const CATALOG_LINK = `<${CATALOG_PATH}>; rel="api-catalog"`
export const DISCOVERY_LINKS = [
  `<${LLMS_PATH}>; rel="describedby"; type="text/plain"`,
  CATALOG_LINK,
  `<${OPENAPI_PATH}>; rel="service-desc"; type="application/json"`,
].join(', ')
