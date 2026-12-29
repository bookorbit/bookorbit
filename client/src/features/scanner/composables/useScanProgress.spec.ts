import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

class FakeSocket extends EventEmitter {
  connect = vi.fn<() => void>()
  disconnect = vi.fn<() => void>()
}

const mocks = vi.hoisted(() => ({ createAuthenticatedSocket: vi.fn<(namespace: string) => unknown>() }))

vi.mock('@/lib/socket', () => ({ createAuthenticatedSocket: mocks.createAuthenticatedSocket }))

let socket: FakeSocket

async function load() {
  vi.resetModules()
  return await import('./useScanProgress')
}

describe('the scan connection across sessions', () => {
  beforeEach(() => {
    socket = new FakeSocket()
    mocks.createAuthenticatedSocket.mockReset().mockReturnValue(socket)
  })

  it('opens once and leaves an open connection alone', async () => {
    const { openScanSocket } = await load()
    openScanSocket()
    openScanSocket()
    expect(mocks.createAuthenticatedSocket).toHaveBeenCalledOnce()
    expect(socket.connect).not.toHaveBeenCalled()
  })

  it('reopens the same socket for the next session, keeping the listeners on it', async () => {
    const { openScanSocket, disconnectScanSocket, getSocket } = await load()
    openScanSocket()
    const listener = vi.fn<() => void>()
    getSocket().on('books:changed', listener)

    disconnectScanSocket()
    expect(socket.disconnect).toHaveBeenCalledOnce()

    openScanSocket()
    expect(socket.connect).toHaveBeenCalledOnce()
    expect(mocks.createAuthenticatedSocket).toHaveBeenCalledOnce()
    socket.emit('books:changed')
    expect(listener).toHaveBeenCalledOnce()
  })

  it('stays closed while pages leaving after a sign-out remove their listeners', async () => {
    const { openScanSocket, disconnectScanSocket, getSocket } = await load()
    openScanSocket()
    disconnectScanSocket()
    getSocket().off('books:changed', () => undefined)
    expect(socket.connect).not.toHaveBeenCalled()
  })

  it('forgets the last session’s libraries, so the next one joins its own', async () => {
    const { openScanSocket, disconnectScanSocket, useScanProgress } = await load()
    openScanSocket()
    const joined: number[] = []
    socket.on('subscribe:library', (id: number) => joined.push(id))
    useScanProgress().subscribeLibrary(3)

    disconnectScanSocket()
    openScanSocket()
    socket.emit('connect')
    expect(joined).toEqual([3])

    useScanProgress().subscribeLibrary(3)
    expect(joined).toEqual([3, 3])
  })

  it('does nothing on sign-out when no connection was ever opened', async () => {
    const { disconnectScanSocket, openScanSocket } = await load()
    disconnectScanSocket()
    openScanSocket()
    expect(socket.disconnect).not.toHaveBeenCalled()
    expect(socket.connect).not.toHaveBeenCalled()
  })
})
