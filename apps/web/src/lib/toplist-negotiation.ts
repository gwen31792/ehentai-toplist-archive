import { CONTENT_SIGNAL, DISCOVERY_LINKS } from './site'

// next-intl 选择语言后，OpenNext 会重新编码 Location。恢复原串，保留标签分隔符和非法转义。
export function preserveMarkdownSearch(url: URL, response: Response) {
  const location = response.headers.get('Location')
  if (response.status !== 307 || !location) return response
  const target = new URL(location, url)
  if (target.origin !== url.origin || target.search === url.search) return response
  const redirect = new Response(response.body, response)
  redirect.headers.set('Location', target.pathname + url.search)
  return redirect
}

// 两种表示都是 UTF-8。先按具体程度选中各自的权重，显式 q=0 不能被通配符覆盖。
function preferredFormat(accept: string) {
  const weights = new Map<string, number>()
  // 引号内的逗号属于参数值，不能被误读为另一个媒体类型。
  const ranges = accept.toLowerCase().replace(/"(?:[^"\\]|\\.)*"/g, value => value.replaceAll(',', ' '))
  for (const range of ranges.split(',')) {
    const [type, ...params] = range.split(';').map(part => part.trim())
    if (!['text/html', 'text/markdown', 'text/*', '*/*'].includes(type)) continue
    let key = type
    let q = 1
    for (const param of params) {
      if (!param) continue
      if (/^charset\s*=\s*(?:utf-8|"utf-8")$/.test(param)) {
        key = type + ';charset=utf-8'
        continue
      }
      const weight = /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.exec(param)
      // 其他媒体参数（例如非 UTF-8 字符集）与我们提供的格式不匹配。
      if (!weight) {
        q = -1
        break
      }
      q = Number(weight[1])
    }
    if (q >= 0) weights.set(key, Math.max(weights.get(key) ?? 0, q))
  }
  const quality = (type: string) => weights.get(type + ';charset=utf-8') ?? weights.get(type)
  const fallback = quality('text/*') ?? quality('*/*') ?? 0
  const html = quality('text/html') ?? fallback
  const explicitMarkdown = quality('text/markdown')
  const markdown = explicitMarkdown ?? fallback
  // 同权时只响应明确列出的 Markdown，避免浏览器的通配符改变页面格式。
  if (markdown > html || (markdown > 0 && explicitMarkdown === html)) return 'markdown'
  return html > 0 ? 'html' : null
}

// 只改写发往双语榜单的普通请求。直链和协商请求交给同一个 Next.js 路由处理。
export async function serveToplistPage(request: Request, url: URL, forward: (request: Request) => Promise<Response>) {
  const { headers } = request
  if (
    headers.has('RSC')
    || headers.has('Next-Router-Prefetch')
    || headers.has('Next-Router-Segment-Prefetch')
    || headers.has('Next-Router-State-Tree')
    || headers.get('Purpose') === 'prefetch'
    || headers.get('Sec-Purpose')?.includes('prefetch')
    || url.searchParams.has('_rsc')
  ) {
    return forward(request)
  }

  const format = preferredFormat(headers.get('Accept') || '*/*')
  if (!format) {
    return new Response(null, {
      status: 406,
      headers: {
        'Content-Signal': CONTENT_SIGNAL,
        'Link': DISCOVERY_LINKS,
        'Vary': 'Accept',
        'Cache-Control': 'no-store',
      },
    })
  }
  if (format === 'markdown') {
    url.pathname += '/index.md'
    request = new Request(url, request)
  }

  // 保留 Next.js 的导航缓存维度以及原有响应流，不缓存整页。
  const response = await forward(request)
  const vary = response.headers.get('Vary')?.toLowerCase().split(/,\s*/)
  if (vary?.includes('accept') || vary?.includes('*')) return response
  const varied = new Response(response.body, response)
  varied.headers.append('Vary', 'Accept')
  return varied
}
