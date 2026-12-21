import { beforeEach, describe, expect, it, vi } from 'vitest'

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))

vi.mock('@/lib/api', () => ({ api: apiMock }))

import { DEFAULT_TITLE_ORDER_MODE } from '@bookorbit/types'
import { titleOrderEpoch, useTitleOrderPreference } from '../useTitleOrderPreference'

const ENDPOINT = '/api/v1/user-preferences/title-order'

function answer(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: () => Promise.resolve(body) } as Response
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function putBodies(): unknown[] {
  return apiMock.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(String(init?.body)))
}

describe('useTitleOrderPreference', () => {
  beforeEach(async () => {
    apiMock.mockReset()
    // Module-level state is shared by design, so each test starts from a saved Library Order.
    apiMock.mockResolvedValueOnce(answer({ settings: { mode: 'library' } }))
    await useTitleOrderPreference().load()
    apiMock.mockReset()
  })

  it('starts on Library Order, the default for every reader', () => {
    expect(DEFAULT_TITLE_ORDER_MODE).toBe('library')
    expect(useTitleOrderPreference().mode.value).toBe('library')
  })

  it('reads the saved mode from the server', async () => {
    apiMock.mockResolvedValueOnce(answer({ settings: { mode: 'original' } }))
    const { mode, loaded, load } = useTitleOrderPreference()

    await expect(load()).resolves.toBe(true)

    expect(apiMock).toHaveBeenCalledWith(ENDPOINT)
    expect(mode.value).toBe('original')
    expect(loaded.value).toBe(true)
  })

  it('shows Library Order for a mode this build does not know or an empty answer', async () => {
    const { mode, load } = useTitleOrderPreference()

    apiMock.mockResolvedValueOnce(answer({ settings: { mode: 'phonetic' } }))
    await load()
    expect(mode.value).toBe('library')

    apiMock.mockResolvedValueOnce(answer({}))
    await load()
    expect(mode.value).toBe('library')
  })

  it('asks the server every time, so another account on the same tab never inherits the last mode', async () => {
    const { mode, load } = useTitleOrderPreference()
    apiMock.mockResolvedValueOnce(answer({ settings: { mode: 'original' } }))
    await load()
    apiMock.mockResolvedValueOnce(answer({ settings: { mode: 'library' } }))
    await load()

    expect(apiMock).toHaveBeenCalledTimes(2)
    expect(mode.value).toBe('library')
  })

  it('shares one request between callers that arrive together', async () => {
    const pending = deferred<Response>()
    apiMock.mockReturnValueOnce(pending.promise)
    const { load } = useTitleOrderPreference()

    const first = load()
    const second = load()
    pending.resolve(answer({ settings: { mode: 'library' } }))
    await Promise.all([first, second])

    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a refused read', () => apiMock.mockResolvedValueOnce(answer({}, false))],
    ['a failed request', () => apiMock.mockRejectedValueOnce(new Error('offline'))],
  ])('keeps the mode it had after %s and says so', async (_label, arrange) => {
    arrange()
    const { mode, load, loading } = useTitleOrderPreference()

    await expect(load()).resolves.toBe(false)

    expect(mode.value).toBe('library')
    expect(loading.value).toBe(false)
  })

  it('saves a new mode and then starts every listing over', async () => {
    apiMock.mockResolvedValueOnce(answer(null))
    const { mode, saving, setMode } = useTitleOrderPreference()
    const before = titleOrderEpoch.value

    await expect(setMode('original')).resolves.toBe(true)

    expect(apiMock).toHaveBeenCalledWith(ENDPOINT, expect.objectContaining({ method: 'PUT', headers: { 'Content-Type': 'application/json' } }))
    expect(putBodies()).toEqual([{ settings: { mode: 'original' } }])
    expect(mode.value).toBe('original')
    expect(saving.value).toBe(false)
    expect(titleOrderEpoch.value).toBe(before + 1)
  })

  it('moves the epoch only after the server accepted the change', async () => {
    const pending = deferred<Response>()
    apiMock.mockReturnValueOnce(pending.promise)
    const { mode, saving, setMode } = useTitleOrderPreference()
    const before = titleOrderEpoch.value

    const saved = setMode('original')

    expect(mode.value).toBe('original')
    expect(saving.value).toBe(true)
    expect(titleOrderEpoch.value).toBe(before)

    pending.resolve(answer(null))
    await saved
    expect(titleOrderEpoch.value).toBe(before + 1)
  })

  it.each([
    ['refuses it', () => apiMock.mockResolvedValueOnce(answer({}, false))],
    ['cannot be reached', () => apiMock.mockRejectedValueOnce(new Error('offline'))],
  ])('puts the mode back and leaves the listings alone when the server %s', async (_label, arrange) => {
    arrange()
    const { mode, saving, setMode } = useTitleOrderPreference()
    const before = titleOrderEpoch.value

    await expect(setMode('original')).resolves.toBe(false)

    expect(mode.value).toBe('library')
    expect(saving.value).toBe(false)
    expect(titleOrderEpoch.value).toBe(before)
  })

  it('does nothing for the mode already in use', async () => {
    const { setMode } = useTitleOrderPreference()
    const before = titleOrderEpoch.value

    await expect(setMode('library')).resolves.toBe(true)

    expect(apiMock).not.toHaveBeenCalled()
    expect(titleOrderEpoch.value).toBe(before)
  })

  it('refuses a second change while one is being saved', async () => {
    const pending = deferred<Response>()
    apiMock.mockReturnValueOnce(pending.promise)
    const { setMode } = useTitleOrderPreference()

    const first = setMode('original')
    await expect(setMode('library')).resolves.toBe(false)
    pending.resolve(answer(null))
    await first

    expect(apiMock).toHaveBeenCalledTimes(1)
  })

  it('does not let a read that was already under way undo a change being saved', async () => {
    const read = deferred<Response>()
    const write = deferred<Response>()
    apiMock.mockReturnValueOnce(read.promise).mockReturnValueOnce(write.promise)
    const { mode, load, setMode } = useTitleOrderPreference()

    const loading = load()
    const saving = setMode('original')
    read.resolve(answer({ settings: { mode: 'library' } }))
    await loading

    expect(mode.value).toBe('original')
    write.resolve(answer(null))
    await saving
    expect(mode.value).toBe('original')
  })
})
