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

export function validPreviewUrl(value: string | null): value is string {
  if (!value) return false
  const url = URL.parse(value)
  return url?.origin === 'https://ehgt.org' && !url.username && !url.password
}

export function validTorrentsUrl(value: string | null, id: number): value is string {
  if (!value) return false
  const url = URL.parse(value)
  return (
    url?.origin === 'https://e-hentai.org'
    && !url.username
    && !url.password
    && url.pathname === '/gallerytorrents.php'
    && url.searchParams.get('gid') === String(id)
    && /^[a-zA-Z0-9]+$/.test(url.searchParams.get('t') ?? '')
  )
}
