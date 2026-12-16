/** 榜单周期，对应数据库的 period_type 字段。 */
export const TOPLIST_PERIOD_TYPES = ['day', 'month', 'year', 'all'] as const

export type PeriodType = (typeof TOPLIST_PERIOD_TYPES)[number]
