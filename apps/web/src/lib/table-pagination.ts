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
