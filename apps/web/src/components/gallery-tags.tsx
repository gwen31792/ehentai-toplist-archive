import { useTranslations } from 'next-intl'

import { splitTags } from '@/lib/table-filters'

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

function Tag({ label }: { label: string }) {
  return (
    <span
      title={label}
      className="max-w-full truncate rounded border border-zinc-400 bg-zinc-50 px-[5px] text-xs font-bold text-zinc-700 dark:border-zinc-500 dark:bg-zinc-800 dark:text-zinc-200"
    >
      {label}
    </span>
  )
}

export function CompactTags({ tags }: { tags: string }) {
  return (
    <div className="flex h-4.5 flex-wrap gap-1 overflow-hidden opacity-75">
      {splitTags(tags)
        .slice(0, 12)
        .map((tag, index) => (
          <Tag key={index} label={parseTag(tag).label} />
        ))}
    </div>
  )
}

// 只改变展示，保留完整标签用于筛选。分组沿用原始顺序，未知命名空间显示原名。
export function ExtendedTags({ tags }: { tags: string }) {
  const t = useTranslations('components.dataTable')
  const groups = new Map<string, string[]>()
  for (const tag of splitTags(tags)) {
    const { namespace, label } = parseTag(tag)
    const group = groups.get(namespace)
    if (group) group.push(label)
    else groups.set(namespace, [label])
  }

  return (
    <dl className="grid grid-cols-[minmax(62px,max-content)_minmax(0,1fr)] items-start gap-x-[5px] gap-y-[9px]">
      {Array.from(groups, ([namespace, labels]) => (
        <div key={namespace} className="contents">
          <dt className="max-w-24 text-right leading-4.5 wrap-anywhere text-zinc-600 dark:text-zinc-300">
            {t('namespaceLabel', { name: t.has(`namespaces.${namespace}`) ? t(`namespaces.${namespace}`) : namespace })}
          </dt>
          <dd className="flex min-w-0 flex-wrap gap-x-1 gap-y-[5px]">
            {labels.map((label, index) => (
              <Tag key={index} label={label} />
            ))}
          </dd>
        </div>
      ))}
    </dl>
  )
}
