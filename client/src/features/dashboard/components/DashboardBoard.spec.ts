import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import type { AuthUser, GetStartedWidgetData, ScrollerConfig } from '@bookorbit/types'

import type { DashboardWidgetType } from '../lib/widget-lineup'

const state = vi.hoisted(() => ({
  width: null as unknown as { value: number },
  user: null as unknown as { value: unknown },
  collections: null as unknown as { value: { id: number; name: string }[] },
  mounted: [] as string[],
  mayRequest: true,
  fetchOnItsWay: vi.fn<() => Promise<unknown>>(),
  fetchGetStarted: vi.fn<() => Promise<unknown>>(),
  api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
  leaveGuard: null as null | ((to: unknown) => boolean),
  me: vi.fn<() => Promise<void>>(),
  push: vi.fn<(to: unknown) => Promise<void>>(),
}))

vi.mock('@vueuse/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@vueuse/core')>()),
  useElementSize: () => ({ width: state.width }),
}))
vi.mock('vue-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-router')>()),
  useRouter: () => ({ push: state.push }),
  onBeforeRouteLeave: (guard: (to: unknown) => boolean) => (state.leaveGuard = guard),
}))
vi.mock('@/lib/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/api')>()), api: state.api }))
vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: state.user, me: state.me }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: () => state.mayRequest, isDemoRestrictedAccount: ref(false) }),
}))
vi.mock('@/features/smart-scope/composables/useSmartScopes', () => ({ useSmartScopes: () => ({ smartScopes: ref([]) }) }))
vi.mock('@/features/collection/composables/useCollections', () => ({ useCollections: () => ({ collections: state.collections }) }))
vi.mock('../api/dashboard-widget.api', () => ({ fetchOnItsWay: state.fetchOnItsWay, fetchGetStarted: state.fetchGetStarted }))
vi.mock('@/features/book-requests/composables/useBookRequestProgress', () => ({
  useBookRequestProgress: () => ({ onRequestsChanged: () => {}, progressByRequest: ref({}) }),
}))

function card(name: string) {
  return {
    default: defineComponent({
      props: { data: { type: Object, default: null }, steps: { type: Array, default: () => [] } },
      setup(props) {
        state.mounted.push(name)
        return () => h('section', { 'data-block': name, 'data-steps': props.steps.length })
      },
    }),
  }
}
vi.mock('@/features/discover/components/DiscoveryShelf.vue', () => card('discovery'))
vi.mock('./DashboardScroller.vue', () => ({
  default: defineComponent({
    props: ['title', 'rows', 'type', 'limit', 'listId'],
    setup(props) {
      state.mounted.push(`shelf ${props.title}`)
      return () => h('section', { 'data-block': `shelf ${props.title}`, 'data-rows': props.rows, 'data-list': props.listId })
    },
  }),
}))
vi.mock('./arrange/ArrangeOptions.vue', () => ({ default: { template: '<i />' } }))
vi.mock('./widgets/CurrentlyReadingWidget.vue', () => card('currently-reading'))
vi.mock('./widgets/GetStartedWidget.vue', () => card('get-started'))
vi.mock('./widgets/HighlightOfTheDayWidget.vue', () => card('highlight-of-the-day'))
vi.mock('./widgets/MonthlyChallengeWidget.vue', () => card('monthly-challenge'))
vi.mock('./widgets/OnItsWayWidget.vue', () => card('on-its-way'))
vi.mock('./widgets/PickForMeWidget.vue', () => card('pick-for-me'))
vi.mock('./widgets/ReadingGoalWidget.vue', () => card('reading-goal'))
vi.mock('./widgets/ReadingStreakWidget.vue', () => card('reading-streak'))
vi.mock('./widgets/TimeToReadWidget.vue', () => card('time-to-read'))
vi.mock('./widgets/WhereWereWeWidget.vue', () => card('where-were-we'))
vi.mock('./widgets/YourAuthorsWidget.vue', () => card('your-authors'))
vi.mock('./widgets/YourSeriesWidget.vue', () => card('your-series'))
vi.mock('./widgets/YourWeekWidget.vue', () => card('your-week'))

import { i18n } from '@/i18n'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useDashboardConfig } from '../composables/useDashboardConfig'
import { DASHBOARD_WIDGET_TYPES } from '../lib/widget-lineup'
import ArrangeDock from './arrange/ArrangeDock.vue'
import DashboardBoard from './DashboardBoard.vue'

enableAutoUnmount(afterEach)

const shelf = (id: string, type: ScrollerConfig['type'], overrides: Partial<ScrollerConfig> = {}): ScrollerConfig => ({
  id,
  type,
  label: type,
  enabled: true,
  order: Number(id),
  limit: 20,
  rows: 1,
  ...overrides,
})
const READER: GetStartedWidgetData = { steps: [], waiting: [], openBooks: { reading: 9, listening: 9 } }
const NEW_READER: GetStartedWidgetData = {
  steps: [
    { id: 'open-book', done: false },
    { id: 'set-goal', done: false },
  ],
  waiting: ['currently-reading', 'where-were-we', 'your-week', 'reading-streak', 'highlight-of-the-day'],
  openBooks: { reading: 0, listening: 0 },
}

function chooseWidgets(...types: DashboardWidgetType[]) {
  const order = [...types, ...DASHBOARD_WIDGET_TYPES.filter((type) => !types.includes(type))]
  const widgets = order.map((type, index) => ({ id: type, type, enabled: types.includes(type), order: index + 1 }))
  ;(state.user as Ref<AuthUser>).value = { id: 7, settings: { dashboardConfig: { widgets } } } as unknown as AuthUser
}

async function show() {
  const wrapper = mount(DashboardBoard, {
    attachTo: document.body,
    props: { arranging: false, 'onUpdate:arranging': (arranging: boolean) => wrapper.setProps({ arranging }) },
    global: { stubs: { ConfirmDialog: { props: ['open'], emits: ['confirm', 'cancel'], template: '<b v-if="open" data-leave />' } } },
  })
  await flushPromises()
  return wrapper
}
type Board = Awaited<ReturnType<typeof show>>
const blocks = (wrapper: Board) => wrapper.findAll('[data-block]').map((block) => block.attributes('data-block'))
const keys = (wrapper: Board) => wrapper.findAll('[data-block-key]').map((block) => block.attributes('data-block-key'))
const press = async (wrapper: Board, name: string) => {
  await wrapper
    .findAll('button')
    .find((button) => (button.attributes('aria-label') ?? button.text()) === name)!
    .trigger('click')
  await flushPromises()
}
async function arrange(wrapper: Board) {
  await wrapper.setProps({ arranging: true })
  await flushPromises()
}
const saved = () => JSON.parse(String(state.api.mock.calls.at(-1)?.[1]?.body ?? 'null'))

describe('DashboardBoard', () => {
  beforeEach(() => {
    i18n.global.locale.value = 'en'
    localStorage.clear()
    HTMLElement.prototype.scrollIntoView = vi.fn<() => void>()
    state.width = ref(1152)
    state.user = ref(null)
    state.collections = ref([])
    state.mayRequest = true
    chooseWidgets('currently-reading', 'reading-goal', 'time-to-read', 'reading-streak')
    useDashboardConfig().reset()
    useDashboardConfig().saveScrollers([shelf('2', 'random'), shelf('1', 'recently-added'), shelf('3', 'want-to-read', { enabled: false })])
    state.mounted = []
    state.fetchOnItsWay.mockReset().mockResolvedValue({ books: [], total: 0 })
    state.fetchGetStarted.mockReset().mockResolvedValue(READER)
    state.api.mockReset().mockImplementation(async (_url, init) => {
      const { settings } = JSON.parse(String(init?.body ?? '{}')) as { settings: object }
      return new Response(JSON.stringify({ id: 7, settings }), { status: 200 })
    })
    state.push.mockReset()
    // The account as the server has it after the last save.
    state.me.mockReset().mockImplementation(async () => {
      ;(state.user as Ref<AuthUser>).value = { id: 7, settings: saved().settings } as unknown as AuthUser
    })
  })

  describe('as it is read', () => {
    it('leads with two rows of cards, then the shelves in their own order', async () => {
      expect(blocks(await show())).toEqual([
        'currently-reading',
        'reading-goal',
        'time-to-read',
        'reading-streak',
        'shelf Discover Something New',
        'shelf Recently Added',
      ])
    })

    it('moves cards to other rows on a resize without loading them again', async () => {
      const wrapper = await show()
      expect(state.mounted).toHaveLength(6)

      state.width.value = 1600
      await nextTick()

      expect(blocks(wrapper).slice(0, 4)).toEqual(['currently-reading', 'reading-goal', 'time-to-read', 'reading-streak'])
      expect(state.mounted).toHaveLength(6)
    })

    it('gives the requests card a place only while something is coming', async () => {
      chooseWidgets('reading-goal', 'on-its-way')
      expect(blocks(await show())).not.toContain('on-its-way')

      state.fetchOnItsWay.mockResolvedValue({ books: [{ requestId: 1 }], total: 1 })
      expect(blocks(await show())).toContain('on-its-way')
    })

    it('asks for no requests when the card is off', async () => {
      await show()

      expect(state.fetchOnItsWay).not.toHaveBeenCalled()
    })

    it('says so when there is nothing on it', async () => {
      chooseWidgets()
      useDashboardConfig().saveScrollers([shelf('1', 'random', { enabled: false })])
      const wrapper = await show()

      expect(blocks(wrapper)).toEqual([])
      expect(wrapper.text()).toContain('There is nothing on your dashboard.')
    })
  })

  describe('for a new reader', () => {
    beforeEach(() => {
      ;(state.user as Ref<AuthUser>).value = { id: 7, settings: {} } as unknown as AuthUser
      useDashboardConfig().reset()
      state.fetchGetStarted.mockResolvedValue(NEW_READER)
    })

    it('shows only what a library can fill, with the first steps in the sixth place', async () => {
      expect(blocks(await show())).toEqual([
        'pick-for-me',
        'time-to-read',
        'reading-goal',
        'your-authors',
        'your-series',
        'get-started',
        'shelf Discover Something New',
        'shelf Recently Added',
      ])
    })

    it('brings cards in as there is something to show, and the shelf of open books after the third', async () => {
      state.fetchGetStarted.mockResolvedValue({ ...NEW_READER, waiting: ['highlight-of-the-day'], openBooks: { reading: 3, listening: 2 } })
      const shown = blocks(await show())

      expect(shown.slice(0, 3)).toEqual(['currently-reading', 'reading-goal', 'pick-for-me'])
      expect(shown).not.toContain('highlight-of-the-day')
      expect(shown).toContain('shelf Continue Reading')
      expect(shown).not.toContain('shelf Continue Listening')
    })

    it('lets the first steps go when they are all taken, or closed', async () => {
      state.fetchGetStarted.mockResolvedValue({ ...NEW_READER, steps: NEW_READER.steps.map((step) => ({ ...step, done: true })) })
      expect(blocks(await show())).not.toContain('get-started')

      state.fetchGetStarted.mockResolvedValue(NEW_READER)
      ;(state.user as Ref<AuthUser>).value = { id: 7, settings: { dashboardConfig: { getStartedClosed: true } } } as unknown as AuthUser
      expect(blocks(await show())).not.toContain('get-started')
    })

    it('does not offer to set a goal where no card can', async () => {
      chooseWidgets('pick-for-me')

      expect((await show()).get('[data-block="get-started"]').attributes('data-steps')).toBe('1')
    })

    it('leaves the choice of a page that was arranged alone', async () => {
      chooseWidgets('your-series', 'currently-reading', 'reading-goal')

      expect(blocks(await show()).filter((block) => !block!.startsWith('shelf'))).toEqual(['your-series', 'reading-goal', 'get-started'])
    })
  })

  describe('as it is arranged', () => {
    it('adds discovery to an existing page and saves its position among the cards', async () => {
      const wrapper = await show()
      const previous = blocks(wrapper)
      await wrapper.setProps({ discoveryEnabled: true })
      expect(blocks(wrapper)).toEqual([...previous, 'discovery'])
      await arrange(wrapper)
      for (let move = 0; move < 3; move++) {
        await wrapper.get('[data-block-key="shelf-discovery"] [data-grip]').trigger('keydown', { key: 'ArrowUp' })
        await flushPromises()
      }
      const at = keys(wrapper).indexOf('shelf-discovery')
      expect(at).toBeLessThan(4)
      expect(at).toBeGreaterThan(0)
      await press(wrapper, 'Done')
      expect(blocks(wrapper).indexOf('discovery')).toBe(at)
      expect(state.mounted.filter((name) => name === 'discovery')).toHaveLength(1)
      const stored = JSON.parse(localStorage.getItem('bookorbit:dashboard:config')!)
      expect(stored.scrollers[0]).toMatchObject({ type: 'discovery', enabled: true, after: at })
      await wrapper.setProps({ discoveryEnabled: false })
      await arrange(wrapper)
      expect(keys(wrapper)).not.toContain('shelf-discovery')
      expect(wrapper.text()).not.toContain('Beyond your library')
    })

    it('supports late access, movement, removal and adding back from the phone tray', async () => {
      state.width.value = 360
      const wrapper = await show()
      await arrange(wrapper)
      await wrapper.setProps({ discoveryEnabled: true })
      await press(wrapper, 'Move Beyond your library up')
      expect(keys(wrapper).at(-2)).toBe('shelf-discovery')
      await press(wrapper, 'Remove Beyond your library')
      await press(wrapper, 'Done')
      expect(blocks(wrapper)).not.toContain('discovery')
      await arrange(wrapper)
      await press(wrapper, 'Add Beyond your library')
      await press(wrapper, 'Done')
      expect(blocks(wrapper)).toContain('discovery')
    })

    it('keeps the cards and shelves that are on it, without loading them again', async () => {
      const wrapper = await show()
      const loaded = state.mounted.length
      await arrange(wrapper)

      expect(keys(wrapper)).toEqual(['card-currently-reading', 'card-reading-goal', 'card-time-to-read', 'card-reading-streak', 'shelf-2', 'shelf-1'])
      expect(state.mounted).toHaveLength(loaded)
      expect(wrapper.get('[data-block="reading-goal"]').element.closest('[inert]')).not.toBeNull()
    })

    it('holds a place for a card that is still waiting', async () => {
      state.fetchGetStarted.mockResolvedValue({ ...READER, waiting: ['reading-streak'] })
      const wrapper = await show()
      expect(blocks(wrapper)).not.toContain('reading-streak')
      await arrange(wrapper)

      expect(wrapper.get('[data-block-key="card-reading-streak"]').text()).toContain('Joins after your first day of reading.')
    })

    it('moves a block with the arrow keys and says where it went', async () => {
      const wrapper = await show()
      await arrange(wrapper)

      await wrapper.get('[data-block-key="card-reading-goal"] [data-grip]').trigger('keydown', { key: 'ArrowUp' })
      await flushPromises()

      expect(keys(wrapper).slice(0, 2)).toEqual(['card-reading-goal', 'card-currently-reading'])
      expect(wrapper.get('p[role="status"]').text()).toBe('Reading Goal: position 1 of 6')
      expect(document.activeElement?.getAttribute('aria-label')).toBe('Move Reading Goal')
    })

    it('takes a card off and puts it back from the tray', async () => {
      const wrapper = await show()
      await arrange(wrapper)

      await press(wrapper, 'Remove Reading Goal')
      expect(keys(wrapper)).not.toContain('card-reading-goal')
      expect(wrapper.get('p[role="status"]').text()).toBe('Reading Goal removed')

      await press(wrapper, 'Add Reading Goal')
      expect(keys(wrapper)).toContain('card-reading-goal')
    })

    it('offers the collections that have no shelf yet, and shows and saves the one that is picked', async () => {
      state.collections.value = [
        { id: 6, name: 'Summer 2026' },
        { id: 8, name: 'Winter' },
      ]
      const wrapper = await show()
      await arrange(wrapper)
      const dock = wrapper.getComponent(ArrangeDock)
      expect(dock.props('lists')).toMatchObject([{ type: 'collection', lists: [{ id: 6 }, { id: 8 }] }])

      dock.vm.$emit('add', { kind: 'shelf', type: 'collection', list: { id: 6, name: 'Summer 2026' } })
      await flushPromises()
      expect(dock.props('lists')).toMatchObject([{ type: 'collection', lists: [{ id: 8 }] }])

      await press(wrapper, 'Done')
      expect(wrapper.get('[data-block="shelf Summer 2026"]').attributes('data-list')).toBe('6')
      expect(useDashboardConfig().scrollers.value).toContainEqual(
        expect.objectContaining({ type: 'collection', label: 'Summer 2026', collectionId: 6 }),
      )
    })

    it('saves the page as it stands, and shows it that way', async () => {
      const wrapper = await show()
      await arrange(wrapper)
      await press(wrapper, 'Remove Reading Streak')
      await wrapper.get('[data-block-key="shelf-1"] [data-grip]').trigger('keydown', { key: 'ArrowUp' })
      await flushPromises()
      const arranged = keys(wrapper)

      await press(wrapper, 'Done')

      expect(saved().settings.dashboardConfig.widgets.filter((widget: { enabled: boolean }) => widget.enabled)).toMatchObject([
        { type: 'currently-reading' },
        { type: 'reading-goal' },
        { type: 'time-to-read' },
      ])
      expect(wrapper.props('arranging')).toBe(false)
      expect(arranged).toEqual(['card-currently-reading', 'card-reading-goal', 'card-time-to-read', 'shelf-1', 'shelf-2'])
      expect(blocks(wrapper)).toEqual(['currently-reading', 'reading-goal', 'time-to-read', 'shelf Recently Added', 'shelf Discover Something New'])
      expect(wrapper.emitted('restart')).toBeUndefined()
    })

    it('loads a shelf again for the books its new rows need', async () => {
      const wrapper = await show()
      await arrange(wrapper)
      state.mounted = []

      await wrapper.get('[data-block-key="shelf-1"] [data-testid="shelf-rows"] button:last-child').trigger('click')

      expect(state.mounted).toEqual(['shelf Recently Added'])
      expect(wrapper.get('[data-block="shelf Recently Added"]').attributes('data-rows')).toBe('3')
    })

    it('forgets everything on Cancel', async () => {
      const wrapper = await show()
      const before = blocks(wrapper)
      await arrange(wrapper)
      await press(wrapper, 'Remove Reading Goal')
      await press(wrapper, 'Cancel')

      expect(blocks(wrapper)).toEqual(before)
      expect(state.api).not.toHaveBeenCalled()
    })

    it('stays open with a message when saving failed', async () => {
      state.api.mockResolvedValue(new Response(null, { status: 500 }))
      const wrapper = await show()
      await arrange(wrapper)
      await press(wrapper, 'Remove Reading Goal')
      await press(wrapper, 'Done')

      expect(wrapper.props('arranging')).toBe(true)
      expect(wrapper.get('[role="alert"]').text()).toContain('Could not save')
      expect(keys(wrapper)).not.toContain('card-reading-goal')
    })

    it('asks before a changed page is left, and not before an unchanged one', async () => {
      const wrapper = await show()
      expect(state.leaveGuard!({ path: '/authors' })).toBe(true)
      await arrange(wrapper)
      expect(state.leaveGuard!({ path: '/authors' })).toBe(true)

      await press(wrapper, 'Remove Reading Goal')
      expect(state.leaveGuard!({ path: '/authors' })).toBe(false)
      await nextTick()
      expect(wrapper.find('[data-leave]').exists()).toBe(true)

      await wrapper.getComponent(ConfirmDialog).vm.$emit('confirm')
      await flushPromises()
      expect(state.push).toHaveBeenCalledWith({ path: '/authors' })
      expect(wrapper.props('arranging')).toBe(false)
    })

    it('is a list on a phone, with the page kept behind it', async () => {
      state.width.value = 360
      const wrapper = await show()
      const loaded = state.mounted.length
      await arrange(wrapper)

      expect(wrapper.findAll('li[data-block-key]')).toHaveLength(6)
      expect(keys(wrapper)).toHaveLength(6)
      expect(state.mounted).toHaveLength(loaded)

      await press(wrapper, 'Move Time to Read down')
      expect(keys(wrapper).indexOf('card-time-to-read')).toBeGreaterThan(keys(wrapper).indexOf('card-reading-streak'))
    })
  })
})
