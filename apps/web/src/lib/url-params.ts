// 遇到无效参数时，页面只回退对应字段，API 在查询前返回 400。

import { TOPLIST_PERIOD_TYPES, type PeriodType } from '@ehentai-toplist-archive/db'
import { isValid, parse } from 'date-fns'

import { FIRST_LIST_DATE, getLatestListDate } from '@/lib/toplist-date'

/**
 * 解析 URL 中的日期字符串（YYYY-MM-DD）为 UTC Date
 */
export function parseDate(dateString: string | null): Date | null {
  if (!dateString) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return null

  const parsed = parse(dateString, 'yyyy-MM-dd', new Date())
  if (!isValid(parsed)) return null

  // 转换为 UTC Date
  const [year, month, day] = dateString.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

/**
 * 验证日期是否在允许范围内（使用 UTC）
 */
export function validateDateRange(date: Date | null): date is Date {
  if (!date || !isValid(date)) return false
  return date >= FIRST_LIST_DATE && date <= getLatestListDate()
}

export function isValidListDate(value: string): boolean {
  return validateDateRange(parseDate(value))
}

export function isPeriodType(value: string | null): value is PeriodType {
  return TOPLIST_PERIOD_TYPES.some(period => period === value)
}

export interface ResolvedToplistParams {
  selectedDateString: string
  selectedType: PeriodType
}

// 首页和 HTTP 发现链接共用回退规则，生成链接时无需导入数据库查询模块。
export function resolveToplistParams({
  dateParam,
  periodTypeParam,
}: {
  dateParam: string | null
  periodTypeParam: string | null
}): ResolvedToplistParams {
  return {
    selectedDateString:
      dateParam && isValidListDate(dateParam) ? dateParam : getLatestListDate().toISOString().slice(0, 10),
    selectedType: isPeriodType(periodTypeParam) ? periodTypeParam : 'day',
  }
}
