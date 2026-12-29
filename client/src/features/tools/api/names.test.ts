import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '@/lib/api'
import { NamesError, deleteNames, fetchNames, fetchSameNames, setAuthorSortName, setRememberMerges, updateNameRule } from './names'

vi.mock('@/lib/api', () => ({ api: vi.fn<(...args: unknown[]) => unknown>() }))
const mocked = vi.mocked(api)

const ok = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) }) as Response
const failed = (status: number, body: () => Promise<unknown>) => ({ ok: false, status, json: body }) as Response
const lastCall = () => mocked.mock.lastCall as [string, RequestInit]

describe('names api', () => {
  beforeEach(() => mocked.mockReset())

  it('leaves an empty search out of the address', async () => {
    mocked.mockResolvedValue(ok({}))
    await fetchNames('genre', { filter: 'all', search: '', sort: 'name', order: 'asc', page: 1, pageSize: 50 })
    expect(lastCall()[0]).toBe('/api/v1/names/genre?filter=all&sort=name&order=asc&page=1&pageSize=50')
    await fetchSameNames('author', 'R & R')
    expect(lastCall()[0]).toBe('/api/v1/names/author/same?search=R+%26+R')
  })

  it('sends changes as JSON', async () => {
    mocked.mockResolvedValue(ok({}))
    await deleteNames('genre', { match: { filter: 'empty' }, updateFiles: false })
    expect(lastCall()).toEqual([
      '/api/v1/names/genre/delete',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ match: { filter: 'empty' }, updateFiles: false }) }),
    ])
    await updateNameRule(4, 'A', ['B'])
    expect(lastCall()).toEqual(['/api/v1/names/rules/4', expect.objectContaining({ method: 'PATCH' })])
    await setRememberMerges(false)
    expect(lastCall()).toEqual(['/api/v1/names/rules/remember', expect.objectContaining({ method: 'PUT', body: '{"on":false}' })])
  })

  it('carries the server code of a failure, or none when the answer has no such thing', async () => {
    mocked.mockResolvedValueOnce(failed(409, () => Promise.resolve({ errorCode: 'NAME_RULE_EXISTS' })))
    await expect(setAuthorSortName(1, 'King, Stephen')).rejects.toMatchObject({ status: 409, code: 'NAME_RULE_EXISTS' })
    mocked.mockResolvedValueOnce(failed(502, () => Promise.reject(new Error('not JSON'))))
    const error = await setAuthorSortName(1, null).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(NamesError)
    expect(error).toMatchObject({ status: 502, code: null })
  })
})
