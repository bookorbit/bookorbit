import { api } from '@/lib/api'
import type {
  BlockedGenresPage,
  EntityType,
  KeptApartPage,
  LookAlikes,
  NameChangeResult,
  NameDeletePreview,
  NameDeleteRequest,
  NameDeleteResult,
  NameDetail,
  NameFilter,
  NameId,
  NameMergeGroup,
  NameMergePreview,
  NameMergeRequest,
  NameRule,
  NameRulesPage,
  NameSelection,
  NameSort,
  NameSplitGroup,
  NameSplitPreview,
  NameSplitRequest,
  NameSplitResult,
  NameUndoResult,
  NamesPage,
  NamesSummary,
  SameNameGroups,
} from '@bookorbit/types'

const BASE = '/api/v1/names'

/** Carries the server's error code, so the page can say what went wrong in its own words. */
export class NamesError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(code ?? `Names request failed with ${status}`)
    this.name = 'NamesError'
  }
}

type QueryValue = string | number | undefined

function toQuery(params: Record<string, QueryValue>): string {
  const entries = Object.entries(params).filter(([, value]) => value !== undefined && value !== '')
  return entries.length > 0 ? `?${new URLSearchParams(entries.map(([key, value]) => [key, String(value)]))}` : ''
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  const res = await api(`${BASE}/${path}`, init)
  if (res.ok) return res
  const body: unknown = await res.json().catch(() => null)
  const code = body && typeof body === 'object' && 'errorCode' in body && typeof body.errorCode === 'string' ? body.errorCode : null
  throw new NamesError(res.status, code)
}

async function get<T>(path: string, params: Record<string, QueryValue> = {}, signal?: AbortSignal): Promise<T> {
  return (await send(`${path}${toQuery(params)}`, { signal })).json()
}

function withBody(method: string, body: unknown, signal?: AbortSignal): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  return (await send(path, withBody('POST', body, signal))).json()
}

export interface ListNamesParams {
  filter: NameFilter
  search?: string
  sort: NameSort
  order: 'asc' | 'desc'
  page: number
  pageSize: number
}

export interface PageParams {
  search?: string
  page: number
  pageSize: number
}

export const fetchNamesSummary = () => get<NamesSummary>('summary')

export const fetchNames = (kind: EntityType, params: ListNamesParams, signal?: AbortSignal) => get<NamesPage>(kind, { ...params }, signal)

export const fetchSameNames = (kind: EntityType, search: string | undefined, signal?: AbortSignal) =>
  get<SameNameGroups>(`${kind}/same`, { search }, signal)

export const fetchLookAlikes = (kind: EntityType, params: PageParams, signal?: AbortSignal) =>
  get<LookAlikes>(`${kind}/look-alikes`, { ...params }, signal)

export const fetchNameDetail = (kind: EntityType, id: NameId, signal?: AbortSignal) => get<NameDetail>(`${kind}/detail`, { id }, signal)

export const previewNameMerge = (kind: EntityType, groups: NameMergeGroup[], signal?: AbortSignal) =>
  post<NameMergePreview>(`${kind}/merge/preview`, { groups }, signal)

export const mergeNames = (kind: EntityType, request: NameMergeRequest) => post<NameChangeResult>(`${kind}/merge`, request)

export const renameName = (kind: EntityType, id: NameId, name: string, updateFiles: boolean) =>
  post<NameChangeResult>(`${kind}/rename`, { id, name, updateFiles })

export const undoNameChanges = (ids: string[]) => post<NameUndoResult>('undo', { ids })

export async function setAuthorSortName(id: number, sortName: string | null): Promise<void> {
  await send('author/sort-name', withBody('POST', { id, sortName }))
}

export const previewNameSplit = (kind: EntityType, splits: NameSplitGroup[], signal?: AbortSignal) =>
  post<NameSplitPreview>(`${kind}/split/preview`, { splits }, signal)

export const splitNames = (kind: EntityType, request: NameSplitRequest) => post<NameSplitResult>(`${kind}/split`, request)

export const previewNameDelete = (kind: EntityType, selection: NameSelection, signal?: AbortSignal) =>
  post<NameDeletePreview>(`${kind}/delete/preview`, selection, signal)

export const deleteNames = (kind: EntityType, request: NameDeleteRequest) => post<NameDeleteResult>(`${kind}/delete`, request)

export async function keepNamesApart(kind: EntityType, pairs: { a: NameId; b: NameId }[]): Promise<void> {
  await send(`${kind}/keep-apart`, withBody('POST', { pairs }))
}

export async function matchNamesAgain(kind: EntityType, a: NameId, b: NameId): Promise<void> {
  await send(`${kind}/match-again`, withBody('POST', { a, b }))
}

export const fetchKeptApart = (params: PageParams, signal?: AbortSignal) => get<KeptApartPage>('kept-apart', { ...params }, signal)

export const fetchNameRules = (params: PageParams, signal?: AbortSignal) => get<NameRulesPage>('rules', { ...params }, signal)

/** `createdAt` puts a forgotten one back with the date it had. */
export const createNameRule = (kind: EntityType, from: string, to: string[], createdAt?: string) =>
  post<NameRule>('rules', { kind, from, to, createdAt })

export async function updateNameRule(id: number, from: string, to: string[]): Promise<NameRule> {
  return (await send(`rules/${id}`, withBody('PATCH', { from, to }))).json()
}

export async function deleteNameRule(id: number): Promise<void> {
  await send(`rules/${id}`, { method: 'DELETE' })
}

export async function setRememberMerges(on: boolean): Promise<void> {
  await send('rules/remember', withBody('PUT', { on }))
}

export const fetchBlockedGenres = (params: PageParams, signal?: AbortSignal) => get<BlockedGenresPage>('blocked-genres', { ...params }, signal)

export const blockGenre = (name: string) => post<NameDeleteResult>('blocked-genres', { name })

export async function allowGenre(name: string): Promise<void> {
  await send('blocked-genres/allow', withBody('POST', { name }))
}
