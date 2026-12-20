import { api } from '@/lib/api'
import { apiError } from '@/lib/api-json'
import type {
  IssueDateScope,
  IssueDatesPage,
  IssueYear,
  SeriesBookSort,
  SeriesBooksPage,
  SeriesKind,
  SeriesPage,
  SeriesUnitClass,
  SeriesYears,
  UpdateIssueDatesRequest,
  UpdateIssueDatesResult,
  UpdateSeriesSortNameRequest,
  UpdateSeriesSortNameResult,
} from '@bookorbit/types'
import type { CompletionStatus, SeriesListSort, SortDirection } from '../types/series'

type ListSeriesParams = {
  q?: string
  page: number
  size: number
  sort: SeriesListSort
  order: SortDirection
  libraryId?: number | null
  completionStatus?: CompletionStatus | null
  author?: string | null
  /** Book series or magazines. Servers without `magazines` reject it. */
  kind?: SeriesKind | null
}

type ListSeriesBooksParams = {
  page: number
  size: number
  sort: SeriesBookSort
  order: SortDirection
  libraryId?: number | null
  /** Folds linked editions into one card. Servers without editions support reject it. */
  collapseLinked?: boolean
  /** Volumes (with unclassified books) or chapters (with issues); omitted lists every book. */
  unit?: SeriesUnitClass | null
  /** The issues of one year of a magazine, or `none` for those without a date. */
  year?: IssueYear | null
}

function toQuery(params: Record<string, unknown>): string {
  const entries = Object.entries(params).filter(([, v]) => v != null && v !== '')
  return new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()
}

export async function fetchSeries(params: ListSeriesParams): Promise<SeriesPage> {
  const qs = toQuery(params)
  const res = await api(`/api/v1/series?${qs}`)
  if (!res.ok) throw new Error(`Failed to fetch series: ${res.status}`)
  return res.json()
}

export async function fetchSeriesBooks(seriesId: number, params: ListSeriesBooksParams): Promise<SeriesBooksPage> {
  const qs = toQuery({ ...params, collapseLinked: params.collapseLinked ? 'true' : undefined })
  const res = await api(`/api/v1/series/${seriesId}/books?${qs}`)
  if (!res.ok) throw new Error(`Failed to fetch series books: ${res.status}`)
  return res.json()
}

export async function fetchSeriesYears(seriesId: number, params: { libraryId?: number | null }): Promise<SeriesYears> {
  const res = await api(`/api/v1/series/${seriesId}/years?${toQuery({ ...params, collapseLinked: 'true' })}`)
  if (!res.ok) throw new Error(`Failed to fetch series years: ${res.status}`)
  return res.json()
}

export async function fetchIssueDates(
  seriesId: number,
  params: { scope: IssueDateScope; page: number; size: number; libraryId?: number | null },
): Promise<IssueDatesPage> {
  const res = await api(`/api/v1/series/${seriesId}/issue-dates?${toQuery(params)}`)
  if (!res.ok) throw new Error(`Failed to fetch issue dates: ${res.status}`)
  return res.json()
}

export async function updateIssueDates(seriesId: number, body: UpdateIssueDatesRequest): Promise<UpdateIssueDatesResult> {
  const res = await api(`/api/v1/series/${seriesId}/issue-dates`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await apiError(res, 'magazines.dates.failure.save')
  return res.json()
}

export async function updateSeriesSortName(seriesId: number, body: UpdateSeriesSortNameRequest): Promise<UpdateSeriesSortNameResult> {
  const res = await api(`/api/v1/series/${seriesId}/sort-name`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw await apiError(res, 'titleSorting.seriesSaveFailed')
  return res.json()
}
