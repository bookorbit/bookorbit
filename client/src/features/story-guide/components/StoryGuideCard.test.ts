import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerFeature, StoryGuideInfo, StoryGuideStatus, StoryGuidesAppInfo } from '@bookorbit/types'
import type * as StoryGuideApi from '../api/story-guide.api'
import type * as FilesApi from '../api/story-guide-files.api'

const mocks = vi.hoisted(() => ({
  permissions: new Set<string>(),
  features: ['story-guides'] as string[],
  storyGuides: { building: true, served: true } as StoryGuidesAppInfo | null,
}))

vi.mock('@/features/auth/composables/useAuth', () => ({ useAuth: () => ({ user: { value: null } }) }))

vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => mocks.permissions.has(name), isDemoRestrictedAccount: { value: false } }),
}))

vi.mock('@/features/settings/composables/useAppInfo', async () => {
  const { ref } = await import('vue')
  return {
    useAppInfo: () => ({
      ensureAppInfo: () => Promise.resolve(),
      supportsFeature: (feature: ServerFeature) => mocks.features.includes(feature),
      storyGuides: ref(mocks.storyGuides),
    }),
  }
})

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn<(message: string) => void>(), success: vi.fn<(message: string) => void>() } }))

vi.mock('../api/story-guide.api', () => ({
  getStoryGuideStatus: vi.fn<typeof StoryGuideApi.getStoryGuideStatus>(),
  buildStoryGuide: vi.fn<typeof StoryGuideApi.buildStoryGuide>(),
  retryStoryGuide: vi.fn<typeof StoryGuideApi.retryStoryGuide>(),
  cancelStoryGuide: vi.fn<typeof StoryGuideApi.cancelStoryGuide>(),
  deleteStoryGuide: vi.fn<typeof StoryGuideApi.deleteStoryGuide>(),
  matchStoryGuide: vi.fn<typeof StoryGuideApi.matchStoryGuide>(),
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn<() => Promise<void>>() }) }))

vi.mock('../api/story-guide-files.api', () => ({
  sendStoryGuideFile: vi.fn<typeof FilesApi.sendStoryGuideFile>(),
  getStoryGuideImport: vi.fn<typeof FilesApi.getStoryGuideImport>(),
  decideStoryGuideImport: vi.fn<typeof FilesApi.decideStoryGuideImport>(),
  moveStoryGuideImport: vi.fn<typeof FilesApi.moveStoryGuideImport>(),
  removeStoryGuideImport: vi.fn<typeof FilesApi.removeStoryGuideImport>(),
  getStoryGuideExport: vi.fn<typeof FilesApi.getStoryGuideExport>(),
  downloadStoryGuideFile: vi.fn<typeof FilesApi.downloadStoryGuideFile>(),
  restoreStoryGuide: vi.fn<typeof FilesApi.restoreStoryGuide>(),
}))

import { activateI18nLocale } from '@/i18n'
import * as storyGuideApi from '../api/story-guide.api'
import * as filesApi from '../api/story-guide-files.api'
import StoryGuideCard from './StoryGuideCard.vue'

const MANAGER = ['library_generate_story_guide']
const ADMIN = ['library_generate_story_guide', 'manage_app_settings']

const COUNTS = { people: 29, places: 24, terms: 16, ties: 31, summaries: 14 }

const GUIDE: StoryGuideInfo = {
  builtAt: `${new Date().getFullYear()}-11-09T12:00:00.000Z`,
  models: { fast: { connectionId: 1, model: 'gpt-6-luna' }, careful: { connectionId: 1, model: 'gpt-6.1-terra' } },
  coverage: 1,
  format: 1,
  outdated: false,
  modelsChanged: false,
}

function status(overrides: Partial<StoryGuideStatus> = {}): StoryGuideStatus {
  return {
    fileId: 812,
    textKey: 'a'.repeat(64),
    canManage: true,
    build: { allowed: true },
    guide: null,
    job: null,
    estimate: { words: 98_000, minutes: 6, cost: 0.1 },
    ...overrides,
  }
}

/** The status the server answers a manager without the settings permission: no dollars. */
function withoutCost(value: StoryGuideStatus): StoryGuideStatus {
  const next = structuredClone(value)
  if (next.estimate) delete next.estimate.cost
  if (next.updateEstimate) delete next.updateEstimate.cost
  return next
}

const stubs = {
  DropdownMenu: { template: '<div data-testid="menu-root"><slot /></div>' },
  DropdownMenuTrigger: { template: '<div><slot /></div>' },
  DropdownMenuContent: { template: '<div data-testid="menu-items"><slot /></div>' },
  DropdownMenuItem: { emits: ['select'], template: '<button type="button" role="menuitem" @click="$emit(\'select\')"><slot /></button>' },
  DropdownMenuSeparator: { template: '<hr>' },
  RouterLink: { props: ['to'], template: '<a :data-to="to.name"><slot /></a>' },
}

type Card = Awaited<ReturnType<typeof mountCard>>

async function mountCard(value: StoryGuideStatus | null, permissions: string[] = ADMIN) {
  mocks.permissions = new Set(permissions)
  if (value) vi.mocked(storyGuideApi.getStoryGuideStatus).mockResolvedValue({ kind: 'fresh', status: value, etag: '"e"' })
  const wrapper = mount(StoryGuideCard, { props: { bookId: 7, bookTitle: 'Emma' }, attachTo: document.body, global: { stubs } })
  await flushPromises()
  return wrapper
}

/** The tile's colour, the status line and the reason line: what the card says at a glance. */
function header(wrapper: Card) {
  return {
    state: wrapper.get('[data-testid="story-guide-card"]').attributes('data-state'),
    tone: wrapper.get('[data-testid="story-guide-tile"]').attributes('data-tone'),
    line: wrapper.get('[data-testid="story-guide-status"]').text(),
    why: wrapper.find('[data-testid="story-guide-why"]').exists() ? wrapper.get('[data-testid="story-guide-why"]').text() : null,
  }
}

function menuItems(wrapper: Card): string[] {
  return wrapper.findAll('[role="menuitem"]').map((item) => item.text())
}

function buttons(wrapper: Card, selector: string): string[] {
  return wrapper
    .get(selector)
    .findAll('button')
    .map((button) => button.text())
}

function dialog(): HTMLElement | null {
  return document.body.querySelector('[data-testid="story-guide-confirmation"]')
}

function choose(label: string) {
  const button = [...(dialog()?.querySelectorAll('button') ?? [])].find((element) => element.textContent?.trim() === label)
  if (!button) throw new Error(`No dialog button "${label}"`)
  button.click()
}

async function openFromMenu(wrapper: Card, label: string) {
  const item = wrapper.findAll('[role="menuitem"]').find((element) => element.text() === label)
  if (!item) throw new Error(`No menu item "${label}"`)
  await item.trigger('click')
  await flushPromises()
}

describe('StoryGuideCard', () => {
  beforeAll(() => {
    activateI18nLocale('en')
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.features = ['story-guides']
    mocks.storyGuides = { building: true, served: true }
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  describe('anatomy', () => {
    it('keeps the title, one status line and one strip in every state', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, counts: COUNTS } }))
      const card = wrapper.get('[data-testid="story-guide-card"]')
      expect(card.get('h3').text()).toBe('Story guide')
      expect(card.attributes('aria-labelledby')).toBe(card.get('h3').attributes('id'))
      expect(wrapper.findAll('[data-testid="story-guide-status"]')).toHaveLength(1)
      expect(wrapper.get('[data-testid="story-guide-tile"]').attributes('aria-hidden')).toBe('true')
    })

    it('announces what the server changes, and not each step of a running build', async () => {
      const paused = await mountCard(status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate' } }))
      expect(paused.get('[data-testid="story-guide-status"]').element.parentElement?.getAttribute('aria-live')).toBe('polite')
      paused.unmount()
      const running = await mountCard(status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 1, total: 4 } }))
      expect(running.get('[data-testid="story-guide-status"]').element.parentElement?.getAttribute('aria-live')).toBe('off')
    })
  })

  describe('by role', () => {
    it('shows a reader what the guide holds, with a button for what it is for and no menu', async () => {
      const reading = status({
        canManage: false,
        build: { allowed: false },
        estimate: undefined,
        guide: { ...GUIDE, models: undefined, counts: COUNTS },
      })
      const wrapper = await mountCard(reading, [])
      expect(storyGuideApi.getStoryGuideStatus).toHaveBeenCalledOnce()
      expect(header(wrapper)).toEqual({ state: 'readerReady', tone: 'primary', line: 'Ready in the apps', why: null })
      expect(wrapper.get('[data-testid="story-guide-ready"]').text()).toBe('Ready in the apps')
      expect(wrapper.findAll('[data-testid="story-guide-counts"] li').map((item) => item.findAll('span').map((part) => part.text()))).toEqual([
        ['29', 'People'],
        ['24', 'Places'],
        ['16', 'Terms'],
        ['31', 'Ties'],
        ['14', 'Summaries'],
      ])
      expect(wrapper.get('[data-testid="story-guide-info"]').attributes('aria-label')).toBe('How the story guide works in the apps')
      expect(wrapper.find('[data-testid="story-guide-menu"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="story-guide-built"]').exists()).toBe(false)
      expect(wrapper.text()).not.toMatch(/gpt-|Built|Rebuild|Delete/)
    })

    it('shows a reader a guide on its way, and nothing about how far it has got', async () => {
      const wrapper = await mountCard(
        status({ canManage: false, build: { allowed: false }, estimate: undefined, job: { kind: 'build', state: 'running' } }),
        [],
      )
      expect(header(wrapper)).toEqual({ state: 'readerBuilding', tone: 'primary', line: 'Being built for the apps', why: null })
      expect(wrapper.get('[data-testid="story-guide-reader-building"]').text()).toBe('Being built for the apps')
      expect(wrapper.find('[data-testid="story-guide-orbit"]').exists()).toBe(true)
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="story-guide-menu"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="story-guide-info"]').exists()).toBe(false)
    })

    it('shows a reader nothing for a book with no guide, and asks nothing of a server that has none', async () => {
      const without = await mountCard(status({ canManage: false, build: { allowed: false }, estimate: undefined }), [])
      expect(without.find('[data-testid="story-guide-card"]').exists()).toBe(false)
      without.unmount()
      vi.mocked(storyGuideApi.getStoryGuideStatus).mockClear()
      mocks.storyGuides = { building: true, served: false }
      const none = await mountCard(null, [])
      expect(storyGuideApi.getStoryGuideStatus).not.toHaveBeenCalled()
      expect(none.find('[data-testid="story-guide-card"]').exists()).toBe(false)
    })

    it('gives an account the server says cannot manage guides the reader card, whatever permission it holds', async () => {
      const wrapper = await mountCard(status({ canManage: false, build: { allowed: false }, guide: { ...GUIDE, counts: COUNTS } }), MANAGER)
      expect(wrapper.find('[data-testid="story-guide-info"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="story-guide-menu"]').exists()).toBe(false)
    })

    it('shows nothing on a server without story guides', async () => {
      mocks.features = []
      mocks.storyGuides = null
      const wrapper = await mountCard(null)
      expect(storyGuideApi.getStoryGuideStatus).not.toHaveBeenCalled()
      expect(wrapper.html()).toBe('<!--v-if-->')
    })

    it('gives admins dollars and the settings link, and other managers neither', async () => {
      const paused = status({ job: { kind: 'build', state: 'paused', reason: 'budget' } })
      const admin = await mountCard(paused, ADMIN)
      expect(admin.get('[data-testid="story-guide-settings-hint"]').attributes('data-to')).toBe('settings-admin-ai')
      expect(menuItems(admin)).toEqual(['Try again', 'Cancel build', 'Server AI settings'])
      admin.unmount()

      const manager = await mountCard(withoutCost(paused), MANAGER)
      expect(manager.find('[data-testid="story-guide-settings-hint"]').exists()).toBe(false)
      expect(header(manager)).toMatchObject({ line: 'Paused', why: 'AI budget is used up' })
      expect(manager.text()).toContain("Paused: this month's AI budget is used up.")
      manager.unmount()

      const adminCard = await mountCard(status(), ADMIN)
      const estimate = adminCard.get('[data-testid="story-guide-estimate"]')
      expect(estimate.text()).toBe('About 6 min · $0.10')
      expect(estimate.attributes('title')).toBe('About 6 minutes and $0.10')
      adminCard.unmount()

      const managerCard = await mountCard(withoutCost(status()), MANAGER)
      expect(managerCard.get('[data-testid="story-guide-estimate"]').text()).toBe('About 6 min')
    })
  })

  describe('states', () => {
    it('not built: Build and its estimate in the strip, How it works and Build in the menu', async () => {
      const wrapper = await mountCard(status())
      expect(header(wrapper)).toEqual({ state: 'notBuilt', tone: 'neutral', line: 'Not built yet', why: null })
      expect(wrapper.text()).toContain('Powers Constellations in the BookOrbit apps.')
      expect(buttons(wrapper, '[data-testid="story-guide-build-card"]')).toEqual(['Build'])
      expect(wrapper.get('[data-testid="story-guide-build"]').text()).toBe('Build')
      expect(menuItems(wrapper)).toEqual(['How it works in the apps', 'Build story guide'])
      expect(wrapper.find('[data-testid="story-guide-built"]').exists()).toBe(false)
    })

    it('checking: says so, with no menu', async () => {
      const wrapper = await mountCard(status({ build: { allowed: false, reason: 'checking' }, estimate: undefined }))
      expect(header(wrapper)).toEqual({ state: 'checking', tone: 'neutral', line: 'Checking this book…', why: null })
      expect(wrapper.find('[data-testid="story-guide-menu"]').exists()).toBe(false)
    })

    it('waiting: the books ahead, and Cancel build in the menu', async () => {
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'queued', position: 3 } }))
      expect(header(wrapper)).toEqual({ state: 'waiting', tone: 'primary', line: 'Queued · 2 books ahead', why: null })
      expect(wrapper.get('[data-testid="story-guide-waiting"]').text()).toBe('Queued · 2 books ahead')
      expect(menuItems(wrapper)).toEqual(['Cancel build'])
    })

    it('building: the share done, the phase, the time left and a progress bar', async () => {
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'running', phase: 'lines', done: 11, total: 34, minutesLeft: 1 } }))
      expect(header(wrapper)).toEqual({ state: 'building', tone: 'primary', line: 'Building · 32%', why: null })
      expect(wrapper.find('[data-testid="story-guide-orbit"]').exists()).toBe(true)
      const row = wrapper.get('[data-testid="story-guide-progress"]')
      expect(row.text()).toContain('Writing descriptions · 12 of 34')
      expect(row.text()).toContain('1 min left')
      const bar = row.get('[role="progressbar"]')
      expect(bar.attributes('aria-valuenow')).toBe('32')
      expect(bar.attributes('aria-label')).toBe('Writing descriptions, chapter 12 of 34')
      expect(menuItems(wrapper)).toEqual(['Cancel build'])
    })

    it('rebuilding beside the guide: ready while it runs, and the guide still deletable', async () => {
      const wrapper = await mountCard(
        status({ guide: GUIDE, job: { kind: 'rebuild', state: 'running', phase: 'ties', done: 4, total: 8, minutesLeft: 2 } }),
      )
      expect(header(wrapper)).toMatchObject({ state: 'building', line: 'Ready · rebuilding' })
      expect(wrapper.get('[data-testid="story-guide-progress"]').text()).toContain('Finding ties')
      expect(menuItems(wrapper)).toEqual(['How it works in the apps', 'Cancel build', 'Delete story guide'])
      expect(wrapper.get('[data-testid="story-guide-built"]').text()).toContain('Built Nov 9 · whole book')
    })

    it('built: ready in the apps and what it holds, with the date, models and actions in the menu', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, counts: COUNTS } }))
      expect(header(wrapper)).toEqual({ state: 'ready', tone: 'primary', line: 'Ready in the apps', why: null })
      expect(wrapper.get('[data-testid="story-guide-counts"]').attributes('aria-label')).toBe('What this guide holds')
      const built = wrapper.get('[data-testid="menu-items"]').get('[data-testid="story-guide-built"]')
      expect(built.get('p').text()).toBe('Built Nov 9 · whole book')
      const models = built.get('[data-testid="story-guide-models"]')
      expect(models.attributes('aria-label')).toBe('Models')
      expect(models.findAll('li').map((item) => item.text())).toEqual(['gpt-6-luna', 'gpt-6.1-terra'])
      expect(menuItems(wrapper)).toEqual(['How it works in the apps', 'Rebuild from scratch', 'Delete story guide'])
      expect(wrapper.findAll('[data-testid="menu-items"] hr')).toHaveLength(3)
      expect(wrapper.find('[data-testid="story-guide-info"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="story-guide-pip"]').exists()).toBe(false)
    })

    it('says what it holds in full on hover, and leaves out a kind it holds none of', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, counts: { people: 16, places: 3, terms: 14, ties: 0, summaries: 0 } } }))
      const items = wrapper.findAll('[data-testid="story-guide-counts"] li')
      expect(items.map((item) => item.attributes('title'))).toEqual(['16 people', '3 places', '14 terms'])
      expect(wrapper.find('[data-kind="ties"]').exists()).toBe(false)
    })

    it('draws no counts for a guide from a server that does not say, and the rest of the card as before', async () => {
      const wrapper = await mountCard(status({ guide: GUIDE }))
      expect(wrapper.find('[data-testid="story-guide-counts"]').exists()).toBe(false)
      expect(header(wrapper).line).toBe('Ready in the apps')
    })

    it('opens what the guide does in the apps from the menu, with the date and what the guide covers', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, coverage: 0.92, counts: COUNTS } }))
      await openFromMenu(wrapper, 'How it works in the apps')
      const opened = document.body.querySelector('[data-testid="story-guide-dialog"]')
      expect(opened?.textContent).toContain('Story guide in the apps')
      expect(opened?.textContent).toContain('Emma · Covers 92% of the book · Built Nov 9')
      expect(opened?.textContent).toContain('Everyone in the book, only as far as you have read.')
      expect(document.body.querySelector('[data-testid="story-guide-how-key"]')?.textContent).toContain('29')
      expect(document.body.querySelector('[data-testid="story-guide-app-store"]')?.getAttribute('href')).toBe(
        'https://apps.apple.com/app/id6811807346',
      )
    })

    it("opens the same dialog from a reader's info button", async () => {
      const wrapper = await mountCard(
        status({ canManage: false, build: { allowed: false }, estimate: undefined, guide: { ...GUIDE, counts: COUNTS } }),
        [],
      )
      await wrapper.get('[data-testid="story-guide-info"]').trigger('click')
      await flushPromises()
      expect(document.body.querySelector('[data-testid="story-guide-dialog"]')?.textContent).toContain('Story guide in the apps')
    })

    it('opens it from the menu of a book with no guide, beside Build', async () => {
      const wrapper = await mountCard(status())
      await openFromMenu(wrapper, 'How it works in the apps')
      expect(document.body.querySelector('[data-testid="story-guide-dialog"]')?.textContent).toContain('Story guide in the apps')
    })

    it('built for another copy: which file in the menu, opening that book when it is another', async () => {
      const source = { bookId: 7, fileId: 811, format: 'epub', title: 'Dune' }
      const same = await mountCard(status({ guide: { ...GUIDE, origin: 'copy', source } }))
      expect(same.get('[data-testid="story-guide-built"] [data-testid="story-guide-from"]').text()).toBe('From another file of this book (EPUB)')
      same.unmount()
      const other = await mountCard(status({ guide: { ...GUIDE, origin: 'copy', source: { ...source, bookId: 9 } } }))
      const link = other.get('[data-testid="story-guide-from"]')
      expect(link.text()).toBe('From your EPUB of Dune')
      expect(link.attributes('data-to')).toBe('book-detail')
      expect(menuItems(other)[0]).toBe('From your EPUB of Dune')
      other.unmount()
      const unknown = await mountCard(status({ guide: { ...GUIDE, origin: 'copy' } }))
      expect(unknown.get('[data-testid="story-guide-from"]').text()).toBe('From another copy of this book')
    })

    it('offered from another copy: what is missing behind the reason, and an answer either way without asking again', async () => {
      const source = { bookId: 9, fileId: 811, format: 'epub', title: 'Dune' }
      const offered = status({ offer: { source, located: 0.94, gap: true, missing: ['Chapter 4'], skipped: false } })
      const wrapper = await mountCard(offered)
      expect(header(wrapper)).toEqual({ state: 'offer', tone: 'primary', line: 'Another copy has one', why: 'Misses 1 part' })
      expect(buttons(wrapper, '[data-testid="story-guide-offer"]')).toEqual(['Use it', 'Not for this copy'])
      expect(menuItems(wrapper)).toEqual(["Use another copy's guide", 'Build story guide'])

      await wrapper.get('[data-testid="story-guide-why"]').trigger('click')
      await flushPromises()
      const detail = document.body.querySelector('[data-testid="story-guide-offer-detail"]')
      expect(detail?.textContent).toContain('Your EPUB of Dune has a story guide that fits most of this copy.')
      expect(detail?.textContent).toContain("This copy doesn't have “Chapter 4”")

      vi.mocked(storyGuideApi.matchStoryGuide).mockResolvedValue(status({ offer: { ...offered.offer!, skipped: true } }))
      await wrapper.get('[data-testid="story-guide-offer"] [data-action="skipOffer"]').trigger('click')
      await flushPromises()
      expect(storyGuideApi.matchStoryGuide).toHaveBeenCalledWith(7, 812, false)
      expect(wrapper.find('[data-testid="story-guide-build-card"]').exists()).toBe(true)
      vi.mocked(storyGuideApi.matchStoryGuide).mockResolvedValue(status({ guide: { ...GUIDE, origin: 'copy', source } }))
      await openFromMenu(wrapper, "Use another copy's guide")
      expect(dialog()).toBeNull()
      expect(storyGuideApi.matchStoryGuide).toHaveBeenLastCalledWith(7, 812, true)
      expect(wrapper.find('[data-testid="story-guide-from"]').exists()).toBe(true)
    })

    it('takes a file from the menu beside Build, and shows the guide once it is there', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      const wrapper = await mountCard(status())
      expect(buttons(wrapper, '[data-testid="story-guide-build-card"]')).toEqual(['Build'])
      expect(menuItems(wrapper)).toEqual(['How it works in the apps', 'Build story guide', 'Import'])
      await openFromMenu(wrapper, 'Import')
      const sheet = document.body.querySelector<HTMLElement>('[data-testid="story-guide-dialog"]')!
      expect(sheet.textContent).toContain('Emma')
      expect(document.activeElement?.getAttribute('data-testid')).toBe('story-guide-import-dropzone')

      const facts = { builtAt: GUIDE.builtAt, models: ['m'], people: 2, places: 1, terms: 0, ties: 0, summaries: 0, fixes: 0 }
      vi.mocked(filesApi.sendStoryGuideFile).mockResolvedValue({
        id: 4,
        fileName: 'emma.storyguide',
        status: 'attached',
        createdAt: GUIDE.builtAt,
        source: null,
        book: { bookId: 7, fileId: 812, title: 'Emma' },
        guide: facts,
      })
      const imported = { ...GUIDE, models: null, origin: 'import' as const, importedAt: GUIDE.builtAt, modelNames: ['gpt-6.1-terra'] }
      vi.mocked(storyGuideApi.getStoryGuideStatus).mockResolvedValue({ kind: 'fresh', status: status({ guide: imported }), etag: '"f"' })
      const input = sheet.querySelector<HTMLInputElement>('[data-testid="story-guide-import-input"]')!
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'emma.storyguide')] })
      input.dispatchEvent(new Event('change'))
      await flushPromises()
      expect(vi.mocked(filesApi.sendStoryGuideFile).mock.calls[0]!.slice(0, 2)).toEqual([7, 812])
      expect(document.body.querySelector('[data-testid="story-guide-dialog"]')).toBeNull()
      expect(header(wrapper).line).toBe('Ready in the apps')
      expect(wrapper.get('[data-testid="story-guide-imported"]').text()).toBe('Imported Nov 9')
      expect(wrapper.get('[data-testid="story-guide-models"]').text()).toBe('gpt-6.1-terra')
      expect(document.activeElement?.getAttribute('data-testid')).toBe('story-guide-menu')
    })

    it('no guide and none to be built here: Import a guide, with Set up AI for admins', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      mocks.storyGuides = { building: false, served: false }
      const off = status({ build: { allowed: false, reason: 'off' }, estimate: undefined })
      const wrapper = await mountCard(off)
      expect(header(wrapper)).toEqual({ state: 'importOnly', tone: 'neutral', line: 'AI is off on this server', why: null })
      expect(wrapper.text()).toContain("This server can't build one now, but it can use one from another server.")
      const strip = wrapper.get('[data-testid="story-guide-import-card"]')
      expect(strip.findAll('button').map((button) => button.text())).toEqual(['Import a guide'])
      expect(strip.get('a').text()).toBe('Set up AI')
      expect(strip.get('a').attributes('data-to')).toBe('settings-admin-ai')
      wrapper.unmount()
      expect((await mountCard(off, MANAGER)).find('[data-testid="story-guide-import-card"] a').exists()).toBe(false)
    })

    it('an imported guide waits for a choice: opens it', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      vi.mocked(filesApi.getStoryGuideImport).mockReturnValue(new Promise(() => undefined))
      const wrapper = await mountCard(status({ guide: GUIDE, pendingImport: { id: 4, status: 'choose', fileName: 'a' } }))
      expect(header(wrapper)).toEqual({ state: 'importWaiting', tone: 'warning', line: 'Imported guide waiting', why: null })
      const row = wrapper.get('[data-testid="story-guide-pending-import"]')
      expect(row.text()).toContain('Not in use yet')
      expect(wrapper.text()).toContain('An imported guide is waiting for a choice.')
      await row.get('button').trigger('click')
      await vi.waitFor(() => expect(filesApi.getStoryGuideImport).toHaveBeenCalledExactlyOnceWith(4))
      expect(document.body.querySelector('[data-testid="story-guide-dialog"]')?.textContent).toContain('Loading...')
      wrapper.unmount()

      const fresh = await mountCard(status({ pendingImport: { id: 6, status: 'choose', fileName: 'a' } }))
      expect(buttons(fresh, '[data-testid="story-guide-pending-import"]')).toEqual(['Choose'])
      expect(fresh.get('[data-testid="story-guide-pending-import"]').text()).toContain('Hidden until you choose')
      fresh.unmount()

      const checking = await mountCard(status({ pendingImport: { id: 5, status: 'checking', fileName: 'a' } }))
      expect(header(checking)).toEqual({ state: 'importChecking', tone: 'primary', line: 'Checking the import…', why: null })
    })

    it('imported over another guide: puts that one back', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      const until = `${new Date().getFullYear()}-12-30T12:00:00.000Z`
      const previous = { tag: 'b'.repeat(64), imported: false, builtAt: GUIDE.builtAt, until }
      const imported = { ...GUIDE, models: null, origin: 'import' as const, importedAt: GUIDE.builtAt, modelNames: [] }
      const wrapper = await mountCard(status({ guide: imported, previous }))
      expect(header(wrapper)).toEqual({ state: 'previous', tone: 'primary', line: 'Ready · imported Nov 9', why: 'Old one kept to Dec 30' })
      expect(wrapper.text()).toContain('The earlier guide is kept until Dec 30.')
      expect(wrapper.find('[data-testid="story-guide-counts"]').exists()).toBe(false)
      expect(
        wrapper
          .get('[data-testid="story-guide-built"]')
          .findAll('p')
          .map((line) => line.text()),
      ).toEqual(['Built Nov 9 · whole book', 'Imported Nov 9'])
      vi.mocked(filesApi.restoreStoryGuide).mockResolvedValue(status({ guide: GUIDE }))
      await wrapper.get('[data-testid="story-guide-previous"] [data-action="restore"]').trigger('click')
      await flushPromises()
      expect(filesApi.restoreStoryGuide).toHaveBeenCalledExactlyOnceWith(7, 812, previous.tag)
      expect(wrapper.find('[data-testid="story-guide-previous"]').exists()).toBe(false)
    })

    it('moves the asks a failed build pushed out of the strip into the menu', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      vi.mocked(filesApi.getStoryGuideImport).mockReturnValue(new Promise(() => undefined))
      const previous = { tag: 'b'.repeat(64), imported: false, builtAt: GUIDE.builtAt, until: `${new Date().getFullYear()}-12-30T12:00:00.000Z` }
      const wrapper = await mountCard(
        status({
          guide: GUIDE,
          previous,
          pendingImport: { id: 4, status: 'choose', fileName: 'a' },
          job: { kind: 'update', state: 'failed', reason: 'error' },
        }),
      )
      expect(header(wrapper)).toEqual({ state: 'failed', tone: 'destructive', line: 'Update failed', why: 'Something went wrong' })
      expect(menuItems(wrapper).slice(0, 3)).toEqual(['How it works in the apps', 'Decide about the import', 'Put it back'])
      vi.mocked(filesApi.restoreStoryGuide).mockResolvedValue(status({ guide: GUIDE }))
      await openFromMenu(wrapper, 'Put it back')
      expect(filesApi.restoreStoryGuide).toHaveBeenCalledExactlyOnceWith(7, 812, previous.tag)
    })

    it('opens the export from the menu', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      vi.mocked(filesApi.getStoryGuideExport).mockReturnValue(new Promise(() => undefined))
      const wrapper = await mountCard(status({ guide: GUIDE }))
      expect(menuItems(wrapper)).toEqual([
        'How it works in the apps',
        'Rebuild from scratch',
        'Export',
        'Publish to Guide Hub…',
        'Import',
        'Delete story guide',
      ])
      await openFromMenu(wrapper, 'Export')
      expect(filesApi.getStoryGuideExport).toHaveBeenCalledExactlyOnceWith(7, 812)
      expect(document.body.querySelector('[data-testid="story-guide-dialog"]')?.textContent).toContain('Export story guide')
    })

    it('offers to publish a guide built here from the menu, but not one that came from an imported file', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      const built = await mountCard(status({ guide: GUIDE }))
      expect(menuItems(built)).toContain('Publish to Guide Hub…')
      expect(built.find('[data-testid="story-guide-published"]').exists()).toBe(false)
      built.unmount()
      const imported = { ...GUIDE, models: null, origin: 'import' as const, importedAt: GUIDE.builtAt, modelNames: ['gpt-6.1-terra'] }
      expect(menuItems(await mountCard(status({ guide: imported })))).not.toContain('Publish to Guide Hub…')
    })

    it('opens the publish dialog from the menu, saying what leaves the server and who it is published as', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      const wrapper = await mountCard(status({ guide: { ...GUIDE, counts: COUNTS } }))
      await openFromMenu(wrapper, 'Publish to Guide Hub…')
      const opened = document.body.querySelector('[data-testid="story-guide-publish-dialog"]')
      expect(opened?.textContent).toContain('29 people, 24 places, 16 terms, 31 ties, and 14 chapter summaries')
      expect(opened?.textContent).toContain('No text from the book, no names from this server, no costs')
      expect(opened?.textContent).toContain('Publish publicly as your GitHub user.')
      expect(opened?.textContent).toContain('Published guides are public.')
    })

    it('built over part of the book: the share it covers', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, coverage: 0.92 } }))
      expect(header(wrapper).line).toBe('Ready · 92% of the book')
      expect(wrapper.get('[data-testid="story-guide-built"] p').text()).toBe('Built Nov 9 · 92% of the book')
    })

    it('outdated: the pip, Update with its estimate in the strip, and Update first in the menu', async () => {
      const wrapper = await mountCard(status({ guide: { ...GUIDE, outdated: true, counts: COUNTS }, updateEstimate: { minutes: 2, cost: 0.03 } }))
      expect(header(wrapper)).toEqual({ state: 'update', tone: 'primary', line: 'Ready · update available', why: null })
      expect(wrapper.find('[data-testid="story-guide-pip"]').exists()).toBe(true)
      expect(wrapper.find('[data-testid="story-guide-counts"]').exists()).toBe(false)
      const strip = wrapper.get('[data-testid="story-guide-update"]')
      expect(strip.get('button').text()).toBe('Update')
      expect(strip.text()).toContain('2 min · $0.03')
      expect(wrapper.text()).toContain('An improved story guide is available')
      expect(menuItems(wrapper)).toEqual(['How it works in the apps', 'Update story guide', 'Rebuild from scratch', 'Delete story guide'])
    })

    it('paused over the estimate: Continue and Cancel build in the strip and in the menu', async () => {
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate', done: 61, total: 100 } }))
      expect(header(wrapper)).toEqual({ state: 'paused', tone: 'warning', line: 'Paused at 61%', why: 'Over its cost estimate' })
      expect(wrapper.text()).toContain('Paused: this build is costing more than expected.')
      expect(buttons(wrapper, '[data-testid="story-guide-notice"]')).toEqual(['Continue', 'Cancel build'])
      expect(menuItems(wrapper)).toEqual(['Continue', 'Cancel build'])
    })

    it('paused on a used-up quota: Try now, resuming on its own, and Still the case after a try that changed nothing', async () => {
      const paused = status({ job: { kind: 'build', state: 'paused', reason: 'quota', quota: { known: false } } })
      vi.mocked(storyGuideApi.retryStoryGuide).mockResolvedValue(paused)
      const wrapper = await mountCard(paused)
      expect(header(wrapper)).toEqual({ state: 'paused', tone: 'warning', line: 'Paused', why: 'AI quota is used up' })
      const strip = wrapper.get('[data-testid="story-guide-notice"]')
      expect(strip.findAll('button').map((button) => button.text())).toEqual(['Try now'])
      expect(strip.text()).toContain('Resumes on its own')
      await strip.get('[data-action="retry"]').trigger('click')
      await flushPromises()
      expect(storyGuideApi.retryStoryGuide).toHaveBeenCalledWith(7, 812)
      const still = wrapper.get('[data-testid="story-guide-still"]')
      expect(still.text()).toBe('Still the case')
      expect(still.attributes('role')).toBe('status')
    })

    it('failed: a short reason, the whole sentence, the settings link for admins, Try again and Dismiss', async () => {
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'failed', reason: 'low-coverage' } }))
      expect(header(wrapper)).toEqual({ state: 'failed', tone: 'destructive', line: 'Build failed', why: 'AI refused too much' })
      expect(wrapper.text()).toContain('The AI provider refused too much of this book. A different model may work.')
      expect(buttons(wrapper, '[data-testid="story-guide-notice"]')).toEqual(['Try again', 'Dismiss'])
      expect(menuItems(wrapper)).toEqual(['Try again', 'Dismiss', 'Server AI settings'])
    })

    it.each([
      ['too-short', 'Too short for a guide', null, 'This book is too short for a story guide.', false],
      ['too-long', 'Too long for this server', 'Over 250,000 words', "This book is longer than this server's limit of 250,000 words.", true],
      ['off', 'AI is off on this server', null, 'Story guides are turned off on this server.', true],
    ] as const)(
      'not available (%s): the reason, no strip, and only the AI settings in an admin menu',
      async (reason, line, why, sentence, fixable) => {
        const refused = status({ build: { allowed: false, reason, limit: 250_000 }, estimate: undefined })
        const admin = await mountCard(refused)
        expect(header(admin)).toEqual({ state: 'cantBuild', tone: 'neutral', line, why })
        expect(admin.text()).toContain(sentence)
        expect(admin.find('[data-testid="story-guide-notice"]').exists()).toBe(false)
        expect(menuItems(admin)).toEqual(fixable ? ['Server AI settings'] : [])
        admin.unmount()
        expect((await mountCard(refused, MANAGER)).find('[data-testid="story-guide-menu"]').exists()).toBe(false)
      },
    )

    it('not available (too-long) where a file still works: Import a guide in the strip', async () => {
      mocks.features = ['story-guides', 'story-guide-files']
      const wrapper = await mountCard(status({ build: { allowed: false, reason: 'too-long', limit: 250_000 }, estimate: undefined }))
      expect(buttons(wrapper, '[data-testid="story-guide-notice"]')).toEqual(['Import a guide'])
      expect(menuItems(wrapper)).toEqual(['Import', 'Server AI settings'])
    })

    it('not available (no-text-file): nothing at all', async () => {
      const wrapper = await mountCard(status({ build: { allowed: false, reason: 'no-text-file' }, estimate: undefined }))
      expect(wrapper.find('[data-testid="story-guide-card"]').exists()).toBe(false)
    })

    const languageCases: [{ language?: string; languages?: string[] }, string | null, string][] = [
      [
        { language: 'pt', languages: ['en', 'es'] },
        'Book is in Portuguese',
        'This book is in Portuguese. Story guides support books in English and Spanish.',
      ],
      [{ languages: ['en', 'es'] }, null, "Story guides support books in English and Spanish. This book's language isn't one of them yet."],
      [{}, null, "Story guides don't support this book's language yet."],
    ]
    it.each(languageCases)('not available (language %j): says which languages work, with no actions and no menu', async (detail, why, sentence) => {
      const wrapper = await mountCard(status({ build: { allowed: false, reason: 'language', ...detail }, estimate: undefined }))
      expect(header(wrapper)).toEqual({ state: 'cantBuild', tone: 'neutral', line: 'Language not supported', why })
      expect(wrapper.text()).toContain(sentence)
      expect(wrapper.find('[data-testid="story-guide-notice"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="story-guide-menu"]').exists()).toBe(false)
    })
  })

  describe('confirmations', () => {
    it('Build asks first, then sends the build', async () => {
      vi.mocked(storyGuideApi.buildStoryGuide).mockResolvedValue(status({ job: { kind: 'build', state: 'queued', position: 1 } }))
      const wrapper = await mountCard(status())
      await wrapper.get('[data-testid="story-guide-build"]').trigger('click')
      await flushPromises()
      expect(dialog()?.textContent).toContain('Build a story guide?')
      expect(dialog()?.querySelector('[data-testid="story-guide-confirmation-estimate"]')?.textContent?.trim()).toBe('About 6 minutes and $0.10.')
      expect(storyGuideApi.buildStoryGuide).not.toHaveBeenCalled()
      choose('Build')
      await flushPromises()
      expect(storyGuideApi.buildStoryGuide).toHaveBeenCalledWith(7, 812, 'build')
      expect(dialog()).toBeNull()
      expect(header(wrapper)).toMatchObject({ state: 'waiting', line: 'Queued' })
    })

    it('Cancel in a confirmation sends nothing', async () => {
      const wrapper = await mountCard(status())
      await openFromMenu(wrapper, 'Build story guide')
      choose('Cancel')
      await flushPromises()
      expect(dialog()).toBeNull()
      expect(storyGuideApi.buildStoryGuide).not.toHaveBeenCalled()
    })

    it('Update asks with the update estimate, from the strip and from the menu', async () => {
      vi.mocked(storyGuideApi.buildStoryGuide).mockResolvedValue(status({ guide: GUIDE, job: { kind: 'update', state: 'queued', position: 1 } }))
      const wrapper = await mountCard(status({ guide: { ...GUIDE, outdated: true }, updateEstimate: { minutes: 2, cost: 0.03 } }))
      await wrapper.get('[data-testid="story-guide-update"] button').trigger('click')
      await flushPromises()
      expect(dialog()?.textContent).toContain('Update the story guide?')
      expect(dialog()?.textContent).toContain('About 2 minutes and $0.03.')
      choose('Cancel')
      await flushPromises()
      await openFromMenu(wrapper, 'Update story guide')
      choose('Update')
      await flushPromises()
      expect(storyGuideApi.buildStoryGuide).toHaveBeenCalledWith(7, 812, 'update')
    })

    it('Rebuild asks first, then sends a rebuild', async () => {
      vi.mocked(storyGuideApi.buildStoryGuide).mockResolvedValue(status({ guide: GUIDE, job: { kind: 'rebuild', state: 'queued', position: 1 } }))
      const wrapper = await mountCard(withoutCost(status({ guide: GUIDE })), MANAGER)
      await openFromMenu(wrapper, 'Rebuild from scratch')
      expect(dialog()?.textContent).toContain('Rebuild the story guide from scratch?')
      expect(dialog()?.textContent).toContain('About 6 minutes.')
      expect(dialog()?.textContent).not.toContain('$')
      choose('Rebuild')
      await flushPromises()
      expect(storyGuideApi.buildStoryGuide).toHaveBeenCalledWith(7, 812, 'rebuild')
    })

    it.each([
      ['Delete guide, keep fixes', 'keep'],
      ['Delete guide and fixes', 'delete'],
    ] as const)('Delete asks about fixes made for everyone: %s', async (label, fixes) => {
      vi.mocked(storyGuideApi.deleteStoryGuide).mockResolvedValue(status())
      const wrapper = await mountCard(status({ guide: GUIDE }))
      await openFromMenu(wrapper, 'Delete story guide')
      expect(dialog()?.textContent).toContain('Delete the story guide?')
      expect(dialog()?.textContent).toContain('Everyone who reads this book loses it.')
      choose(label)
      await flushPromises()
      expect(storyGuideApi.deleteStoryGuide).toHaveBeenCalledWith(7, 812, fixes, 'all')
      expect(wrapper.find('[data-testid="story-guide-build-card"]').exists()).toBe(true)
    })

    it('Delete stacks its three choices, the deletes first and Cancel last', async () => {
      const wrapper = await mountCard(status({ guide: GUIDE }))
      await openFromMenu(wrapper, 'Delete story guide')
      const labels = [...(dialog()?.querySelectorAll('button[data-choice]') ?? [])].map((button) => button.textContent?.trim())
      expect(labels).toEqual(['Delete guide, keep fixes', 'Delete guide and fixes', 'Cancel'])
      expect(document.activeElement?.textContent?.trim()).toBe('Cancel')
    })

    it('Delete on a copy can take it from this copy only', async () => {
      vi.mocked(storyGuideApi.deleteStoryGuide).mockResolvedValue(status())
      const source = { bookId: 7, fileId: 811, format: 'epub', title: 'Dune' }
      const wrapper = await mountCard(status({ guide: { ...GUIDE, origin: 'copy', source, copies: 1 } }))
      await openFromMenu(wrapper, 'Delete story guide')
      expect(dialog()?.textContent).toContain('on this copy and 1 other')
      choose('Remove from this copy only')
      await flushPromises()
      expect(storyGuideApi.deleteStoryGuide).toHaveBeenCalledWith(7, 812, 'keep', 'this')
    })

    it('drops an open confirmation when the page moves to another book', async () => {
      const wrapper = await mountCard(status({ guide: GUIDE }))
      await openFromMenu(wrapper, 'Delete story guide')
      expect(dialog()).not.toBeNull()
      await wrapper.setProps({ bookId: 8 })
      await flushPromises()
      expect(dialog()).toBeNull()
      expect(storyGuideApi.deleteStoryGuide).not.toHaveBeenCalled()
    })

    it('starts Keep building? with no choice focused, since both send something', async () => {
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate' } }))
      await wrapper.get('[data-testid="story-guide-notice"] [data-action="keepBuilding"]').trigger('click')
      await flushPromises()
      expect(document.activeElement).toBe(dialog())
    })

    it('hands focus back to the control that asked when the confirmation closes', async () => {
      const wrapper = await mountCard(status())
      const build = wrapper.get('[data-testid="story-guide-build"]')
      await build.trigger('click')
      await flushPromises()
      choose('Cancel')
      await flushPromises()
      expect(document.activeElement).toBe(build.element)

      await openFromMenu(wrapper, 'Build story guide')
      choose('Cancel')
      await flushPromises()
      expect(document.activeElement).toBe(wrapper.get('[data-testid="story-guide-menu"]').element)
    })

    it('Cancel build asks first and can keep building', async () => {
      vi.mocked(storyGuideApi.cancelStoryGuide).mockResolvedValue(status())
      const wrapper = await mountCard(status({ job: { kind: 'build', state: 'running', phase: 'text', done: 1, total: 2, minutesLeft: 4 } }))
      await openFromMenu(wrapper, 'Cancel build')
      expect(dialog()?.textContent).toContain('Cancel the build?')
      expect(dialog()?.textContent).toContain('Work done so far is kept for next time.')
      choose('Keep building')
      await flushPromises()
      expect(storyGuideApi.cancelStoryGuide).not.toHaveBeenCalled()
      await openFromMenu(wrapper, 'Cancel build')
      choose('Cancel build')
      await flushPromises()
      expect(storyGuideApi.cancelStoryGuide).toHaveBeenCalledWith(7, 812)
      expect(wrapper.find('[data-testid="story-guide-build-card"]').exists()).toBe(true)
    })

    it('Continue asks in dollars for admins and in budget terms for other managers', async () => {
      vi.mocked(storyGuideApi.retryStoryGuide).mockResolvedValue(status({ job: { kind: 'build', state: 'running', phase: 'lines' } }))
      const paused = status({ job: { kind: 'build', state: 'paused', reason: 'over-estimate' } })
      const admin = await mountCard(paused, ADMIN)
      await admin.get('[data-testid="story-guide-notice"] [data-action="keepBuilding"]').trigger('click')
      await flushPromises()
      expect(dialog()?.textContent).toContain('This build has cost $0.30, three times the estimate.')
      choose('Continue')
      await flushPromises()
      expect(storyGuideApi.retryStoryGuide).toHaveBeenCalledWith(7, 812)
      admin.unmount()

      const manager = await mountCard(withoutCost(paused), MANAGER)
      await openFromMenu(manager, 'Continue')
      expect(dialog()?.textContent).toContain('This build is using much more of the AI budget than expected.')
    })

    it('Try again and Dismiss go straight through', async () => {
      vi.mocked(storyGuideApi.retryStoryGuide).mockResolvedValue(status({ job: { kind: 'build', state: 'queued', position: 1 } }))
      vi.mocked(storyGuideApi.cancelStoryGuide).mockResolvedValue(status())
      const failed = status({ job: { kind: 'build', state: 'failed', reason: 'error' } })
      const wrapper = await mountCard(failed)
      await wrapper.get('[data-testid="story-guide-notice"] [data-action="retry"]').trigger('click')
      await flushPromises()
      expect(dialog()).toBeNull()
      expect(storyGuideApi.retryStoryGuide).toHaveBeenCalledWith(7, 812)
      wrapper.unmount()

      const again = await mountCard(failed)
      await openFromMenu(again, 'Dismiss')
      expect(dialog()).toBeNull()
      expect(storyGuideApi.cancelStoryGuide).toHaveBeenCalledWith(7, 812)
    })
  })
})
