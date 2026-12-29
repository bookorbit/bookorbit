import { describe, it, expect, vi, beforeEach } from 'vitest'
import { api } from '@/lib/api'
import { deleteEntity, mergeEntities, renameEntity } from './entity-manager'

vi.mock('@/lib/api', () => ({ api: vi.fn<(...args: unknown[]) => unknown>() }))

const mockedApi = vi.mocked(api)

function mockOkResponse(data: unknown) {
  return { ok: true, status: 200, json: () => Promise.resolve(data) } as Response
}

function mockErrorResponse(status = 500) {
  return { ok: false, status, json: () => Promise.resolve({}) } as Response
}

const BASE = '/api/v1/entity-manager'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('mergeEntities', () => {
  it('returns merge result on ok response', async () => {
    const data = { mergedCount: 1, targetEntityId: 10 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await mergeEntities('tag', { targetEntityId: 10, sourceEntityIds: [11, 12] })

    const [url, opts] = mockedApi.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${BASE}/tag/merge`)
    expect(opts.method).toBe('POST')
    expect(result).toEqual(data)
  })

  it('throws with entityType in message on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(mergeEntities('tag', { targetEntityId: 10, sourceEntityIds: [11] })).rejects.toThrow('Failed to merge tag')
  })
})

describe('renameEntity', () => {
  it('returns rename result on ok response', async () => {
    const data = { entityId: 5, newName: 'Fantasy' }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await renameEntity('genre', { entityId: 5, newName: 'Fantasy' })

    const [url, opts] = mockedApi.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${BASE}/genre/rename`)
    expect(opts.method).toBe('POST')
    expect(result).toEqual(data)
  })

  it('throws with entityType in message on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(renameEntity('genre', { newName: 'Fantasy' })).rejects.toThrow('Failed to rename genre')
  })
})

describe('deleteEntity', () => {
  it('returns delete result on ok response', async () => {
    const data = { deletedCount: 1 }
    mockedApi.mockResolvedValue(mockOkResponse(data))

    const result = await deleteEntity('tag', { entityId: 3, mode: 'soft' })

    const [url, opts] = mockedApi.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${BASE}/tag/delete`)
    expect(opts.method).toBe('POST')
    expect(result).toEqual(data)
  })

  it('throws with entityType in message on non-ok response', async () => {
    mockedApi.mockResolvedValue(mockErrorResponse())

    await expect(deleteEntity('tag', { entityId: 3 })).rejects.toThrow('Failed to delete tag')
  })
})
