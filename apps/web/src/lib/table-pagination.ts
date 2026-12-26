function pageRange(first: number, length: number) {
  return Array.from({ length }, (_, index) => first + index)
}

// 分页栏最多占九格。靠近首尾时展开七个连续页，中间保留当前页及两侧各两页。
export function getPageItems(page: number, pageCount: number): (number | 'before' | 'after')[] {
  if (pageCount <= 9) return pageRange(1, pageCount)
  if (page <= 5) return [...pageRange(1, 7), 'after', pageCount]
  if (page >= pageCount - 4) return [1, 'before', ...pageRange(pageCount - 6, 7)]
  return [1, 'before', ...pageRange(page - 2, 5), 'after', pageCount]
}

// 先检查完整输入，避免把小数、科学计数法或带后缀的内容当作整数页码。
export function parsePageInput(value: string, pageCount: number): number | null {
  if (!/^\d+$/.test(value)) return null
  const page = Number(value)
  return page >= 1 && page <= pageCount ? page : null
}

export interface ListParams {
  dateParam: string | null
  periodTypeParam: string | null
}

// 跨榜返回时 URL 可能先于服务端数据更新，不能由即将卸载的旧榜判断新页码是否越界。
export function getListPageParam(params: URLSearchParams, { dateParam, periodTypeParam }: ListParams) {
  if (params.get('date') !== dateParam || params.get('period_type') !== periodTypeParam) return null
  return params.get('page')
}

// 页码只影响客户端分页。显式翻页可前进、后退，筛选重置和无效页码只替换当前记录。
export function writePage(page: number, mode: 'push' | 'replace') {
  const url = new URL(window.location.href)
  if (page === 1 && !url.searchParams.has('page')) return
  if (page === 1) url.searchParams.delete('page')
  else url.searchParams.set('page', String(page))
  if (url.href === window.location.href) return
  if (mode === 'push') window.history.pushState(null, '', url)
  else window.history.replaceState(null, '', url)
}
