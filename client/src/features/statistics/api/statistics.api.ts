import { api } from '@/lib/api'
import type { StatisticsFilterConfig, UserStatisticsSummary } from '@bookorbit/types'

function buildParams(filters: StatisticsFilterConfig): string {
  const params = new URLSearchParams()
  filters.libraryIds.forEach((id) => params.append('libraryIds', String(id)))
  const str = params.toString()
  return str ? `?${str}` : ''
}

export async function fetchUserStatisticsSummary(filters: StatisticsFilterConfig): Promise<UserStatisticsSummary> {
  const res = await api(`/api/v1/user-statistics/summary${buildParams(filters)}`)
  if (!res.ok) throw new Error(`User statistics summary request failed: ${res.status}`)
  return res.json() as Promise<UserStatisticsSummary>
}
