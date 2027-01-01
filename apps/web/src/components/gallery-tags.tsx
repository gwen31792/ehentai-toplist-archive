import { useState } from 'react'

import { useTranslations } from 'next-intl'

import { parseTag } from '@/lib/gallery-tags'
import { prioritizeSelectedTags } from '@/lib/table-tag-selection'
import { cn } from '@/lib/utils'

import type { TagFilterMode } from '@/lib/table-preferences'

interface GalleryTagsProps {
  tags: string[]
  highlightedTags: Set<string> | null
}

const mobileTagLimit = 5

// Archive 只在窄屏收起靠后的非命中项，分隔符随标签一起隐藏。桌面仍按原顺序显示完整文本。
export function ArchiveTags({
  tags,
  selectedTags,
  mode,
}: {
  tags: string[]
  selectedTags: Set<string> | null
  mode: TagFilterMode
}) {
  const t = useTranslations('components.dataTable')
  const [expanded, setExpanded] = useState(false)
  const rest = tags.slice(mobileTagLimit)
  const hiddenCount = selectedTags ? rest.filter(tag => !selectedTags.has(tag)).length : rest.length

  if (!tags.length) return null
  return (
    <div className="text-sm break-all whitespace-normal max-md:mt-1 max-md:text-[13px] max-md:leading-5 max-md:break-normal max-md:wrap-anywhere max-md:text-zinc-600 dark:max-md:text-zinc-400">
      {selectedTags ? (
        tags.map((tag, index) => {
          const selected = selectedTags.has(tag)
          return (
            <span
              key={index}
              className={!expanded && index >= mobileTagLimit && !selected ? 'max-md:hidden' : undefined}
            >
              {index > 0 && ', '}
              {mode === 'or' ? (
                <span
                  className={
                    selected ? 'font-semibold text-zinc-950 dark:text-zinc-50' : 'text-zinc-600 dark:text-zinc-300'
                  }
                >
                  {tag}
                </span>
              ) : (
                tag
              )}
            </span>
          )
        })
      ) : (
        <>
          {tags.slice(0, mobileTagLimit).join(', ')}
          {rest.length > 0 && (
            <span className={expanded ? 'contents' : 'max-md:hidden md:contents'}>{`, ${rest.join(', ')}`}</span>
          )}
        </>
      )}
      {hiddenCount > 0 && (
        <button
          type="button"
          className="block min-h-8 font-medium text-blue-600 md:hidden dark:text-blue-400"
          onClick={() => setExpanded(value => !value)}
        >
          {expanded ? t('collapseTags') : t('moreTags', { count: hiddenCount })}
        </button>
      )}
    </div>
  )
}

interface TagProps {
  namespace: string
  label: string
  highlighted: boolean
  compact?: boolean
}

function Tag({ namespace, label, highlighted, compact }: TagProps) {
  return (
    <span
      title={`${namespace}:${label}`}
      className={cn(
        'max-w-full truncate rounded-[5px] border px-[5px] text-xs font-bold',
        highlighted
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-zinc-400 bg-zinc-50 text-zinc-700 dark:border-zinc-500 dark:bg-zinc-800 dark:text-zinc-300',
        compact && !highlighted && 'opacity-75',
      )}
    >
      {label}
    </span>
  )
}

// 用筛选器看到的完整标签匹配，先稳定地把命中项移到前面，再限制显示数量。
export function CompactTags({ tags, highlightedTags }: GalleryTagsProps) {
  const ordered = highlightedTags ? prioritizeSelectedTags(tags, highlightedTags) : tags
  return (
    <div className="flex h-4.5 flex-wrap gap-1 overflow-hidden">
      {ordered.slice(0, 12).map((tag, index) => (
        <Tag key={index} {...parseTag(tag)} highlighted={highlightedTags?.has(tag) ?? false} compact />
      ))}
    </div>
  )
}

// 只改变展示，保留完整标签用于筛选。分组沿用原始顺序，未知命名空间显示原名。
export function ExtendedTags({ tags, highlightedTags }: GalleryTagsProps) {
  const t = useTranslations('components.dataTable')
  const groups = new Map<string, { label: string; highlighted: boolean }[]>()
  for (const tag of tags) {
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
