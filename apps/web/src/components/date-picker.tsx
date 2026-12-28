'use client'

import { useState } from 'react'

import { format } from 'date-fns'
import { zhCN, enUS } from 'date-fns/locale'
import { CalendarIcon } from 'lucide-react'
import { useLocale } from 'next-intl'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { FIRST_LIST_DATE, getLatestListDate } from '@/lib/toplist-date'

const localeMap = {
  en: enUS,
  zh: zhCN,
}

type DatePickerLocale = keyof typeof localeMap

interface DatePickerProps {
  dateString: string
  onDateChange: (dateString: string) => void
  disabled?: boolean
}

// 日历读取本地年月日，直接传入 UTC 零点会让西半球用户看到前一天。
function toCalendarDate(utcDate: Date): Date {
  return new Date(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate())
}

export function DatePicker({ dateString, onDateChange, disabled = false }: DatePickerProps) {
  const locale = useLocale() as DatePickerLocale
  const [open, setOpen] = useState(false)
  const firstDate = toCalendarDate(FIRST_LIST_DATE)
  const [lastDate, setLastDate] = useState(() => toCalendarDate(getLatestListDate()))
  const selectedDate = toCalendarDate(new Date(dateString))
  const [month, setMonth] = useState<Date>(() => selectedDate)
  const datePickerLocale = localeMap[locale] ?? localeMap.en
  const formattedDate = format(selectedDate, 'PPP', { locale: datePickerLocale })

  const handleOpenChange = (nextOpen: boolean) => {
    if (disabled || !nextOpen) {
      setOpen(false)
      return
    }

    // 标签页可能一直开到第二天，重新打开日历时刷新可选上限。
    setLastDate(toCalendarDate(getLatestListDate()))
    setMonth(selectedDate)
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="w-70 justify-start bg-zinc-50 text-left font-normal max-sm:w-full max-sm:justify-center max-sm:gap-1.5 max-sm:px-1 dark:bg-zinc-800"
          disabled={disabled}
        >
          <CalendarIcon className="size-4 sm:mr-2" />
          <span className="sm:hidden">{format(selectedDate, 'PP', { locale: datePickerLocale })}</span>
          <span className="max-sm:hidden">{formattedDate}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-auto bg-zinc-50 p-0 max-md:max-h-(--radix-popover-content-available-height) max-md:overflow-y-auto dark:bg-zinc-800"
        side="bottom"
        align="start"
        collisionPadding={8}
      >
        <Calendar
          mode="single"
          selected={selectedDate}
          captionLayout="dropdown"
          required={true} // 防止取消点击传输 undefined 日期
          onSelect={newDate => {
            if (!disabled && newDate && newDate >= firstDate && newDate <= lastDate) {
              setMonth(newDate) // 同步更新月份显示
              setOpen(false)
              onDateChange(format(newDate, 'yyyy-MM-dd'))
            }
          }}
          month={month}
          onMonthChange={setMonth}
          startMonth={firstDate}
          endMonth={lastDate}
          disabled={[{ after: lastDate }, { before: firstDate }]}
          locale={datePickerLocale}
          fixedWeeks
        />
      </PopoverContent>
    </Popover>
  )
}
