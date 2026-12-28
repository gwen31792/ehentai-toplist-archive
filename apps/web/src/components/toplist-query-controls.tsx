'use client'

// 首页顶部的排行榜查询控件：负责日期/周期切换、URL 参数同步和结果更新中的提示。

import { useOptimistic, useTransition } from 'react'

import { usePathname, useRouter } from 'next/navigation'

import { useTranslations } from 'next-intl'

import { DatePicker } from '@/components/date-picker'
import { PendingStatusBadge } from '@/components/pending-status-badge'
import { TypeSelect } from '@/components/type-select'
import { type PeriodType } from '@/lib/types'
import { cn } from '@/lib/utils'

export interface ToplistQueryControlsProps {
  selectedDateString: string
  selectedType: PeriodType
}

export function ToplistQueryControls({ selectedDateString, selectedType }: ToplistQueryControlsProps) {
  const router = useRouter()
  const pathname = usePathname()
  const pendingStatusT = useTranslations('components.pendingStatus')
  const [isPending, startTransition] = useTransition()
  // 乐观值只在导航期间保留；导航完成或前进/返回时，直接使用 server 传入的参数。
  const [currentDateString, setCurrentDateString] = useOptimistic(selectedDateString)
  const [currentType, setCurrentType] = useOptimistic(selectedType)

  // URL 可能省略默认参数，重选同一榜单时无需补齐参数并触发导航。
  const updateURL = (newDateString: string, newType: PeriodType) => {
    if (newDateString === selectedDateString && newType === selectedType) {
      return
    }

    // 翻页只更新浏览器历史。切换榜单时从当前地址保留其他参数，新榜从第一页开始。
    const params = new URLSearchParams(window.location.search)
    const searchParamsString = params.toString()
    params.delete('page')
    params.set('date', newDateString)
    params.set('period_type', newType)
    const query = params.toString()

    startTransition(() => {
      setCurrentDateString(newDateString)
      setCurrentType(newType)
      // URL 中原本无效的日期可能刚过 UTC 零点才开放。同址导航会复用回退后的旧榜。
      if (query === searchParamsString) {
        router.refresh()
        return
      }
      router.push(`${pathname}?${query}`, { scroll: false })
    })
  }

  const handleDateChange = (dateString: string) => {
    updateURL(dateString, currentType)
  }

  const handleTypeChange = (type: PeriodType) => {
    updateURL(currentDateString, type)
  }

  return (
    <div className="relative flex w-full flex-col items-center">
      <div
        className={cn(
          'flex flex-wrap justify-center gap-4 transition-opacity max-sm:grid max-sm:w-[95%] max-sm:grid-cols-2 max-sm:gap-2',
          isPending && 'opacity-75',
        )}
      >
        <DatePicker
          key={isPending ? 'pending' : 'ready'}
          dateString={currentDateString}
          onDateChange={handleDateChange}
          disabled={isPending}
        />
        <TypeSelect type={currentType} onSelectChange={handleTypeChange} disabled={isPending} />
      </div>
      {/* pending 提示做成浮层，idle 时完全不占位，避免查询控件和表格之间留白。 */}
      <PendingStatusBadge show={isPending} text={pendingStatusT('updatingResults')} />
    </div>
  )
}
