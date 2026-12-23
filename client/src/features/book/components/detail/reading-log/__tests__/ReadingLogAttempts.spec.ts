import { mount, RouterLinkStub } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { CawpileRating, ReadingAttempt } from '@bookorbit/types'
import { i18n } from '@/i18n'
import CawpileRatingControl from '@/features/book/components/cawpile/CawpileRatingControl.vue'
import ReadingLogAttempts from '../ReadingLogAttempts.vue'

const state = vi.hoisted(() => ({ settings: {} as { cawpileRatings?: boolean } }))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: ref({ id: 1, settings: state.settings }) }) }))

const scored: CawpileRating = { variant: 'fiction', scores: { c: 9, a: 8, w: 9, p: 7, i: 8, l: 8, e: 10 }, score: 8.4 }

function attempt(overrides: Partial<ReadingAttempt>): ReadingAttempt {
  return {
    id: 1,
    bookId: 12,
    startedOn: '2026-10-01',
    endedOn: '2026-10-18',
    outcome: 'completed',
    origin: 'bookorbit',
    rating: null,
    totalSessions: 0,
    totalSeconds: 0,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-18T00:00:00.000Z',
    ...overrides,
  } as ReadingAttempt
}

const attempts = [
  attempt({ id: 3, startedOn: '2026-10-01', endedOn: '2026-10-18', rating: 4, cawpile: scored }),
  attempt({ id: 2, startedOn: '2026-08-01', endedOn: '2026-08-20', rating: 4, cawpile: null }),
  attempt({ id: 4, startedOn: '2026-11-01', endedOn: null, outcome: null }),
]

function mountAttempts(
  persistCawpile = vi.fn<(attemptId: number, request: unknown) => Promise<boolean>>().mockResolvedValue(true),
  ratingBusyIds: ReadonlySet<number> = new Set(),
) {
  const wrapper = mount(ReadingLogAttempts, {
    props: { attempts, loading: false, saving: false, error: null, canManage: true, bookId: 12, persistCawpile, ratingBusyIds },
    global: { stubs: { RouterLink: RouterLinkStub } },
  })
  return { wrapper, persistCawpile }
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  state.settings = {}
})

describe('ReadingLogAttempts CAWPILE', () => {
  it('leaves every read as it was while the setting is off', () => {
    const { wrapper } = mountAttempts()

    expect(wrapper.findAllComponents(CawpileRatingControl)).toHaveLength(0)
    expect(wrapper.find('[data-test="attempt-rating-line"]').exists()).toBe(false)
    expect(wrapper.findAll('[role="group"]')).toHaveLength(2)
  })

  it('puts a chip beside the stars of every finished read, the empty one included', () => {
    state.settings = { cawpileRatings: true }
    const { wrapper } = mountAttempts()

    const chips = wrapper.findAll('[data-cawpile-chip]')
    expect(chips).toHaveLength(2)
    expect(chips.map((chip) => chip.attributes('aria-label'))).toEqual(['CAWPILE score 8.4 out of 10', 'Rate with CAWPILE'])
  })

  it('saves through the read it belongs to', async () => {
    state.settings = { cawpileRatings: true }
    const { wrapper, persistCawpile } = mountAttempts()

    const controls = wrapper.findAllComponents(CawpileRatingControl)
    await controls[1]!.props('persist')({ variant: 'fiction', scores: scored.scores })

    expect(persistCawpile).toHaveBeenCalledWith(2, { variant: 'fiction', scores: scored.scores })
  })

  it('holds the stars and the chip of a read whose rating is being saved, and only that read', () => {
    state.settings = { cawpileRatings: true }
    const { wrapper } = mountAttempts(undefined, new Set([3]))

    const [busy, idle] = wrapper.findAll('[data-test="attempt-rating-line"]')
    expect(busy!.findAll('[role="group"] button').every((star) => star.attributes('disabled') !== undefined)).toBe(true)
    expect(busy!.get('[data-cawpile-chip]').attributes('disabled')).toBeDefined()
    expect(idle!.findAll('[role="group"] button').some((star) => star.attributes('disabled') !== undefined)).toBe(false)
    expect(idle!.get('[data-cawpile-chip]').attributes('disabled')).toBeUndefined()
  })
})

describe('ReadingLogAttempts merge', () => {
  const mergeButtons = (wrapper: ReturnType<typeof mountAttempts>['wrapper']) =>
    wrapper.findAll('button[aria-label="Merge with the previous attempt"]')
  const panel = (wrapper: ReturnType<typeof mountAttempts>['wrapper']) => wrapper.find('[data-test="attempt-merge"]')

  it('offers it on every attempt that has one before it', async () => {
    const { wrapper } = mountAttempts()
    expect(wrapper.findAll('ol > li')).toHaveLength(3)
    expect(mergeButtons(wrapper)).toHaveLength(2)
    expect(wrapper.findAll('ol > li').at(-1)!.find('button[aria-label="Merge with the previous attempt"]').exists()).toBe(false)

    await wrapper.setProps({ attempts: [attempts[0]!] })
    expect(mergeButtons(wrapper)).toHaveLength(0)
  })

  it('needs no permission, like editing', async () => {
    const { wrapper } = mountAttempts()
    await wrapper.setProps({ canManage: false })
    expect(mergeButtons(wrapper)).toHaveLength(2)
  })

  it('names both attempts and merges only once confirmed', async () => {
    const { wrapper } = mountAttempts()
    await mergeButtons(wrapper)[1]!.trigger('click')

    expect(panel(wrapper).text()).toContain('Merge attempt 2 with attempt 1?')
    expect(panel(wrapper).text()).toContain('keeps the outcome of attempt 2')
    expect(wrapper.emitted('merge')).toBeUndefined()

    await panel(wrapper).findAll('button')[0]!.trigger('click')
    expect(wrapper.emitted('merge')).toEqual([[3, 2]])
    expect(panel(wrapper).exists()).toBe(false)
  })

  it('does nothing when cancelled or while another change is being saved', async () => {
    const { wrapper } = mountAttempts()
    await mergeButtons(wrapper)[0]!.trigger('click')
    await panel(wrapper).findAll('button')[1]!.trigger('click')
    expect(panel(wrapper).exists()).toBe(false)

    await mergeButtons(wrapper)[0]!.trigger('click')
    await wrapper.setProps({ saving: true })
    expect(panel(wrapper).findAll('button')[0]!.attributes('disabled')).toBeDefined()
    expect(wrapper.emitted('merge')).toBeUndefined()
  })

  it('shares its place with the other forms, one at a time', async () => {
    const { wrapper } = mountAttempts()
    await wrapper.findAll('button[aria-label="Edit this attempt"]')[0]!.trigger('click')
    await mergeButtons(wrapper)[0]!.trigger('click')
    expect(wrapper.find('input[type="date"]').exists()).toBe(false)
    expect(panel(wrapper).exists()).toBe(true)

    await wrapper.findAll('button[aria-label="Edit this attempt"]')[0]!.trigger('click')
    expect(panel(wrapper).exists()).toBe(false)
  })

  it('drops the question when the attempt is no longer in the list', async () => {
    const { wrapper } = mountAttempts()
    await mergeButtons(wrapper)[0]!.trigger('click')
    await wrapper.setProps({ attempts: attempts.filter((item) => item.id !== 4) })
    expect(panel(wrapper).exists()).toBe(false)
  })
})
