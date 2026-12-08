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
