export const FIRST_LIST_DATE = new Date('2023-11-15T00:00:00Z')

// 归档在下一次 UTC 零点开放。每次按当前时间计算，避免复用 Worker 时日期停在前一天。
export function getLatestListDate(): Date {
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1))
}
