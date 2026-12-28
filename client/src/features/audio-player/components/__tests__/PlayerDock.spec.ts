import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'

const player = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('../../composables/useAudiobookPlayer', () => ({ useAudiobookPlayer: () => player.current }))
vi.mock('../../composables/useAudiobookUpNext', () => ({ useAudiobookUpNext: () => ({ items: { value: [] } }) }))
vi.mock('../../composables/useJumpUndoToast', () => ({ useJumpUndoToast: () => {} }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<() => void>() }) }))

import PlayerDock from '../PlayerDock.vue'

function makePlayer() {
  return {
    session: ref({ bookId: 7, fileId: 70, title: 'A Book', format: 'm4b', coverUrl: '' }),
    status: ref('ready'),
    errorCode: ref(null),
    chapter: ref(null),
    chapterElapsed: ref(0),
    chapterLength: ref(60),
    chapterLeftWall: ref(60),
    bookLeftWall: ref(600),
    isPlaying: ref(true),
    isBuffering: ref(false),
    peek: ref(false),
    skipForwardSeconds: ref(30),
    skipBackSeconds: ref(10),
    toggle: vi.fn<() => void>(),
    skipForward: vi.fn<() => void>(),
    restore: vi.fn<() => Promise<void>>(() => Promise.resolve()),
    close: vi.fn<(options: { forget: boolean }) => Promise<void>>(() => Promise.resolve()),
  }
}

let audio: ReturnType<typeof makePlayer>
const render = (floating: boolean) =>
  mount(PlayerDock, {
    props: { floating },
    global: {
      stubs: { SpeedControl: true, SleepControl: true, VolumeControl: true, UpNextList: true, PlayerChapterBar: true, PlayerTransport: true },
    },
  })

beforeEach(() => {
  audio = makePlayer()
  player.current = audio
  useTtsMiniPlayerUi().isReaderFooterVisible.value = false
})

describe('PlayerDock over a reader', () => {
  it('can be closed, and holds the speed and the sleep timer', async () => {
    const wrapper = render(true)
    expect(wrapper.findComponent({ name: 'SpeedControl' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'SleepControl' }).exists()).toBe(true)
    await wrapper.get('button[aria-label="Close player"]').trigger('click')
    expect(audio.close).toHaveBeenCalledWith({ forget: true })
    expect(audio.restore).not.toHaveBeenCalled()
  })

  it('makes room for the reader footer', async () => {
    const wrapper = render(true)
    const bar = wrapper.get('[data-testid="audiobook-dock"]')
    expect(bar.classes()).toContain('bottom-4')
    useTtsMiniPlayerUi().isReaderFooterVisible.value = true
    await nextTick()
    expect(bar.classes()).not.toContain('bottom-4')
  })

  it('tells the page how much room it takes once it has arrived', async () => {
    const wrapper = render(true)
    const bar = wrapper.get<HTMLElement>('[data-testid="audiobook-dock"]')
    vi.spyOn(bar.element, 'getBoundingClientRect').mockReturnValue({ top: window.innerHeight - 80, height: 64 } as DOMRect)
    await bar.trigger('transitionend')
    expect(document.documentElement.style.getPropertyValue('--now-playing-clearance')).toBe('92px')
    wrapper.unmount()
    expect(document.documentElement.style.getPropertyValue('--now-playing-clearance')).toBe('0px')
  })
})
