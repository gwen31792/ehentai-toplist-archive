export function rewriteGalleryUrlForExhentai(galleryUrl: string, useExhentaiGalleryLinks: boolean): string {
  if (!useExhentaiGalleryLinks) {
    return galleryUrl
  }

  try {
    const parsedUrl = new URL(galleryUrl)

    if (parsedUrl.host !== 'e-hentai.org') {
      return galleryUrl
    }

    parsedUrl.host = 'exhentai.org'
    return parsedUrl.toString()
  } catch {
    return galleryUrl
  }
}

// 历史资料可能缺失、使用占位值或链接到其他画廊。无效链接只显示名称。
export function validGalleryUrl(url: string | null, id: number): url is string {
  const prefix = `https://e-hentai.org/g/${id}/`
  return !!url && url.startsWith(prefix) && /^[a-zA-Z0-9]+\/?$/.test(url.slice(prefix.length))
}

// 标题和封面共用相同的地址校验，通过后才应用用户选择的站点。
export function getGalleryHref(
  { gallery_url, gallery_id }: { gallery_url: string | null; gallery_id: number },
  useExhentai: boolean,
): string | null {
  return validGalleryUrl(gallery_url, gallery_id) ? rewriteGalleryUrlForExhentai(gallery_url, useExhentai) : null
}

// 旧版浏览器没有 URL.parse。无效地址只隐藏对应的封面或链接，不能中断榜单渲染。
function parseAbsoluteUrl(value: string | null): URL | null {
  if (!value) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

export function validPreviewUrl(value: string | null): value is string {
  const url = parseAbsoluteUrl(value)
  return url?.protocol === 'https:' && url.origin === 'https://ehgt.org' && !url.username && !url.password
}

// next/image 会直出问号前以 .svg 结尾的地址，绕过代理的跳转限制。只在渲染和预加载时跳过。
export function canRenderPreview(value: string | null): value is string {
  return validPreviewUrl(value) && !value.split('?', 1)[0].endsWith('.svg')
}

export function validTorrentsUrl(value: string | null, id: number): value is string {
  const url = parseAbsoluteUrl(value)
  return (
    url?.origin === 'https://e-hentai.org'
    && !url.username
    && !url.password
    && url.pathname === '/gallerytorrents.php'
    && url.searchParams.get('gid') === String(id)
    && /^[a-zA-Z0-9]+$/.test(url.searchParams.get('t') ?? '')
  )
}

// 已放弃所有权的画廊没有上传者。单独的点路径会被浏览器折叠，保留名称但不提供链接。
export function getUploader(uploader: string | null) {
  const name = uploader?.trim()
  if (!name || name === '(Disowned)') return { name: null, href: null }
  const href = name === '.' || name === '..' ? null : `https://e-hentai.org/uploader/${encodeURIComponent(name)}`
  return { name, href }
}
