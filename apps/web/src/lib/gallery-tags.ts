import type { QueryResponseItem } from './types'

// 归档中的翻译只替换标签值，前缀仍沿用 Crawler 的命名空间缩写。
const namespaces = new Map([
  ['l', 'language'],
  ['p', 'parody'],
  ['c', 'character'],
  ['g', 'group'],
  ['a', 'artist'],
  ['cos', 'cosplayer'],
  ['f', 'female'],
  ['m', 'male'],
  ['x', 'mixed'],
  ['loc', 'location'],
  ['o', 'other'],
  ['r', 'reclass'],
  ['t', 'temp'],
])

export function parseTag(tag: string) {
  const colon = tag.indexOf(':')
  if (colon <= 0 || colon === tag.length - 1) return { namespace: 'other', label: tag }
  const prefix = tag.slice(0, colon).trim()
  return { namespace: namespaces.get(prefix) ?? prefix, label: tag.slice(colon + 1).trim() }
}

// 在完整值中搜索，前缀和逗号都属于搜索内容。
export function searchTags(tags: string[], search = '') {
  const term = search.trim().toLowerCase()
  return term ? tags.filter(tag => tag.toLowerCase().includes(term)) : tags
}

function tagPrefix(tag: string) {
  return /^[^:,\s]+:/.exec(tag)?.[0]
}

// Crawler 按原文顺序写入译文，保留前缀，用 ", " 连接。译名内的逗号可能带空格，也可能不带。
// 只认与原文逐项对得上的分界。候选边界过多或前缀不符时，不把可疑片段当成独立译名。
export function translatedTags(original: string[], text: string | null): string[] | null {
  if (!text?.trim()) return null
  const translated = text
    .trim()
    .split(/,\s*(?=[^:,\s]+:\s*\S)/)
    .map(tag => tag.trim())
  if (!original.length) return translated
  if (original.length !== translated.length) return null
  if (!original.every((tag, i) => tagPrefix(tag) === tagPrefix(translated[i]))) return null
  return translated
}

// 原文标签沿用 Crawler 的逗号分隔规则。译文必须走上面的前缀校验，不能再次按逗号拆分。
export function originalTags(text: string | null) {
  return (
    text
      ?.split(',')
      .map(tag => tag.trim())
      .filter(Boolean) ?? []
  )
}

export function localizedTags(item: QueryResponseItem, locale: string) {
  const original = originalTags(item.tags)
  return locale === 'zh' ? (translatedTags(original, item.tags_zh) ?? original) : original
}

// 候选来自未筛选整榜，保留命名空间和大小写。标签搜索与本页条数不影响类型集合。
export function getFilterOptions(rows: QueryResponseItem[], locale: string) {
  const tags = new Set<string>()
  const types = new Set<string>()
  for (const row of rows) {
    const type = row.gallery_type?.trim()
    if (type) types.add(type)
    for (const tag of localizedTags(row, locale)) tags.add(tag)
  }
  return { tags: Array.from(tags).sort(), types: Array.from(types).sort() }
}
