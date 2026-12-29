import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import type { NewerPosition, useReaderProgress } from '../../../shared/composables/useReaderProgress'
import { useNewerPosition } from '../useNewerPosition'

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<() => void>() } }))

const NEWER: NewerPosition = { percentage: 60, stamp: 5, data: { cfi: 'epubcfi(/6/8!/4/2/1:0)', percentage: 60 } }

function setup({ showing = false, asks = true } = {}) {
  const progress = {
    percentage: ref(12),
    cfi: ref<string | null>(null),
    checkForNewerPosition: vi.fn<() => Promise<NewerPosition | null>>(() => Promise.resolve(NEWER)),
    noteNewerPosition: vi.fn<(position: NewerPosition) => void>(),
    keepCurrentPosition: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    adoptNewerPosition: vi.fn<(position: NewerPosition, navigate: () => Promise<void>) => Promise<void>>((position, navigate) => {
      progress.cfi.value = position.data.cfi as string
      return navigate()
    }),
  }
  const calls = {
    goTo: vi.fn<(cfi: string) => Promise<void>>(() => Promise.resolve()),
    onLeave: vi.fn<() => void>(),
    onAdopted: vi.fn<() => void>(),
    onKept: vi.fn<() => void>(),
  }
  let newer!: ReturnType<typeof useNewerPosition>
  mount(
    defineComponent(() => {
      newer = useNewerPosition({
        progress: progress as unknown as ReturnType<typeof useReaderProgress>,
        canAsk: () => asks,
        isShowing: () => showing,
        goToFraction: vi.fn<() => void>(),
        narration: { isPlaying: ref(false), pause: vi.fn<() => void>(), resume: vi.fn<() => void>() },
        ...calls,
      })
      return () => h('div')
    }),
  )
  async function comeBack() {
    window.dispatchEvent(new Event('focus'))
    for (let i = 0; i < 6; i++) await Promise.resolve()
  }
  return { progress, newer, comeBack, ...calls }
}

beforeEach(() => vi.clearAllMocks())

describe('useNewerPosition', () => {
  it('asks on coming back, and goes there when told to', async () => {
    const { newer, comeBack, goTo, onLeave, onAdopted, onKept } = setup()
    await comeBack()
    expect([newer.position.value?.percentage, newer.localPercentage.value]).toEqual([60, 12])

    newer.follow()
    await vi.waitFor(() => expect(onAdopted).toHaveBeenCalledOnce())
    expect(onLeave).toHaveBeenCalledBefore(goTo)
    expect(goTo).toHaveBeenCalledWith(NEWER.data.cfi)
    expect(newer.position.value).toBeNull()
    expect(onKept).not.toHaveBeenCalled()
  })

  it('keeps this place when told to stay', async () => {
    const { newer, comeBack, progress, onKept } = setup()
    await comeBack()
    newer.stay()
    expect(progress.keepCurrentPosition).toHaveBeenCalledWith(NEWER, 'text')
    expect(onKept).toHaveBeenCalledOnce()
    expect(newer.position.value).toBeNull()
  })

  it('asks nothing when the page shows that place already', async () => {
    const { newer, comeBack, progress } = setup({ showing: true })
    await comeBack()
    expect(newer.position.value).toBeNull()
    expect(progress.noteNewerPosition).toHaveBeenCalledWith(NEWER)
  })

  it('does not even look while a voice decides the place', async () => {
    const { comeBack, progress } = setup({ asks: false })
    await comeBack()
    expect(progress.checkForNewerPosition).not.toHaveBeenCalled()
  })
})
