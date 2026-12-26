import { useTranslations } from 'next-intl'

import { splitTags } from '@/lib/table-filters'
import { prioritizeSelectedTags } from '@/lib/table-tag-selection'
import { cn } from '@/lib/utils'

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

function parseTag(tag: string) {
  const colon = tag.indexOf(':')
  if (colon <= 0 || colon === tag.length - 1) return { namespace: 'other', label: tag }
  const prefix = tag.slice(0, colon).trim()
  return { namespace: namespaces.get(prefix) ?? prefix, label: tag.slice(colon + 1).trim() }
}

interface GalleryTagsProps {
  tags: string
  highlightedTags: Set<string> | null
}

function Tag({ namespace, label, highlighted }: { namespace: string; label: string; highlighted: boolean }) {
  return (
    <span
      title={`${namespace}:${label}`}
      className={cn(
        'max-w-full truncate rounded border px-[5px] text-xs font-bold',
        highlighted
          ? 'border-zinc-800 bg-zinc-800 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
          : 'border-zinc-400 bg-zinc-50 text-zinc-700 dark:border-zinc-500 dark:bg-zinc-800 dark:text-zinc-200',
      )}
    >
      {label}
    </span>
  )
}

// 用筛选器看到的完整标签匹配，先稳定地把命中项移到前面，再限制显示数量。
export function CompactTags({ tags, highlightedTags }: GalleryTagsProps) {
  const items = splitTags(tags)
  const ordered = highlightedTags ? prioritizeSelectedTags(items, highlightedTags) : items
  return (
    <div className={cn('flex h-4.5 flex-wrap gap-1 overflow-hidden', !highlightedTags && 'opacity-75')}>
      {ordered.slice(0, 12).map((tag, index) => (
        <Tag key={index} {...parseTag(tag)} highlighted={highlightedTags?.has(tag) ?? false} />
      ))}
    </div>
  )
}

// 只改变展示，保留完整标签用于筛选。分组沿用原始顺序，未知命名空间显示原名。
export function ExtendedTags({ tags, highlightedTags }: GalleryTagsProps) {
  const t = useTranslations('components.dataTable')
  const groups = new Map<string, { label: string; highlighted: boolean }[]>()
  for (const tag of splitTags(tags)) {
    const { namespace, label } = parseTag(tag)
    const group = groups.get(namespace) ?? []
    group.push({ label, highlighted: highlightedTags?.has(tag) ?? false })
    groups.set(namespace, group)
  }

  return (
    <dl className="grid grid-cols-[minmax(62px,max-content)_minmax(0,1fr)] items-start gap-x-[5px] gap-y-[9px]">
      {Array.from(groups, ([namespace, items]) => (
        <div key={namespace} className="contents">
          <dt className="max-w-24 text-right leading-4.5 wrap-anywhere text-zinc-600 dark:text-zinc-300">
            {t('namespaceLabel', { name: t.has(`namespaces.${namespace}`) ? t(`namespaces.${namespace}`) : namespace })}
          </dt>
          <dd className="flex min-w-0 flex-wrap gap-x-1 gap-y-[5px]">
            {items.map((item, index) => (
              <Tag key={index} namespace={namespace} {...item} />
            ))}
          </dd>
        </div>
      ))}
    </dl>
  )
}
