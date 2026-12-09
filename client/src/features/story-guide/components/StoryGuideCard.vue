<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import {
  ArrowUpCircle,
  Ban,
  BookOpen,
  Check,
  CloudUpload,
  Clock,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Galaxy,
  Info,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  Settings,
  Smartphone,
  Sparkles,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  X,
  XCircle,
  type LucideIcon,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import { Button, type ButtonVariants } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAuth } from '@/features/auth/composables/useAuth'
import { formatPercent } from '@/i18n/formatters'
import { copyToClipboard } from '@/lib/clipboard'
import { useStoryGuideImport } from '../composables/useStoryGuideImport'
import { useStoryGuideStatus } from '../composables/useStoryGuideStatus'
import { storyGuideCardView, type StoryGuideCardDot, type StoryGuideCardIcon, type StoryGuideCardTone } from '../lib/story-guide-card-view'
import { storyGuideConfirmation, type StoryGuideConfirmation, type StoryGuideConfirmationChoice } from '../lib/story-guide-confirmation'
import {
  storyGuideActionLabel,
  storyGuideBuiltLine,
  storyGuideFormat,
  storyGuideHowDescription,
  storyGuideImportedLine,
  storyGuideOfferDetail,
} from '../lib/story-guide-copy'
import { storedGuideLink } from '../lib/story-guide-hub'
import { DESTRUCTIVE_STORY_GUIDE_ACTIONS, isStoryGuideClientAction, storyGuideMenu, type StoryGuideAction } from '../lib/story-guide-presentation'
import StoryGuideConfirmDialog from './StoryGuideConfirmDialog.vue'
import StoryGuideCopyName from './StoryGuideCopyName.vue'
import StoryGuideCounts from './StoryGuideCounts.vue'
import StoryGuideHowDialog from './StoryGuideHowDialog.vue'
import StoryGuideExportDialog from './sharing/StoryGuideExportDialog.vue'
import StoryGuideImportDialog from './sharing/StoryGuideImportDialog.vue'
import StoryGuidePublishDialog from './sharing/StoryGuidePublishDialog.vue'

const props = defineProps<{ bookId: number; bookTitle?: string | null }>()

const { t } = useI18n()
const { user } = useAuth()
const headingId = useId()

const { status, presentation, reader, pending, perform, refresh } = useStoryGuideStatus(() => props.bookId)

const fileId = computed(() => status.value?.fileId ?? null)
const title = computed(() => props.bookTitle?.trim() || t('book.untitled'))
const importFlow = useStoryGuideImport({ bookId: () => props.bookId, fileId, changed: () => void refresh() })
const exporting = ref(false)
const howOpen = ref(false)
const publishing = ref(false)
/** Bumped when the publish dialog closes, so what the browser remembers of a publication is read again. */
const publicationRead = ref(0)

const confirming = ref<StoryGuideConfirmation | null>(null)
const busyChoice = ref<string | null>(null)
const menuTrigger = ref<HTMLButtonElement | null>(null)
/** The control that asked: focus goes back there when the confirmation closes. */
const opener = ref<HTMLElement | null>(null)

// A confirmation belongs to the book it was asked on; another book's page drops it unanswered.
watch(
  () => props.bookId,
  () => {
    confirming.value = null
    exporting.value = false
    howOpen.value = false
    publishing.value = false
  },
)

const view = computed(() => storyGuideCardView({ presentation: presentation.value, status: status.value, reader: reader.value }))
const strip = computed(() => view.value.strip)
const offerRow = computed(() => (strip.value?.kind === 'offer' ? strip.value.row : null))

const guide = computed(() => status.value?.guide ?? null)
const counts = computed(() => guide.value?.counts ?? null)
const builtNote = computed(() => presentation.value.builtNote)
const coverage = computed(() => (reader.value?.kind === 'ready' ? reader.value.coverage : (builtNote.value?.coverage ?? null)))
const builtAt = computed(() => {
  const value = guide.value?.builtAt
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
})
const builtLine = computed(() => (builtNote.value ? storyGuideBuiltLine(builtNote.value) : null))
const builtModels = computed(() => builtNote.value?.models ?? [])
const importedLine = computed(() => (builtNote.value ? storyGuideImportedLine(builtNote.value) : null))
/** Whose guide it is, when it was built for another copy of the book. */
const origin = computed(() => {
  const from = builtNote.value?.from ?? null
  if (from === null) return null
  if (from === 'unknown') return { text: t('book.detail.storyGuide.copy.unknown'), book: null }
  const format = storyGuideFormat(from.format)
  if (!from.book) return { text: t('book.detail.storyGuide.copy.sameBook', { format }), book: null }
  const book = from.book.title?.trim() || t('book.untitled')
  return { text: t('book.detail.storyGuide.copy.otherBook', { format, book }), book: from.book.id }
})
const howDescription = computed(() => storyGuideHowDescription(title.value, coverage.value, builtAt.value))
const publishedLink = computed(() => {
  void publicationRead.value
  const built = guide.value?.builtAt
  const id = user.value?.id
  if (!built || id === undefined || !presentation.value.canPublish) return null
  return storedGuideLink(id, props.bookId, fileId.value, built)
})

/** The menu's actions: what the guide does in the apps first, then asks the strip has no room for, then the rest. */
const menuActions = computed<StoryGuideAction[]>(() => {
  const items = storyGuideMenu(presentation.value, publishedLink.value !== null)
  const rest: StoryGuideAction[] = items.filter((action) => action !== 'howItWorks')
  const explains = items.includes('howItWorks') || strip.value?.kind === 'build'
  const extras = view.value.menuExtras.filter((action) => !rest.includes(action))
  return [...(explains ? (['howItWorks'] as const) : []), ...extras, ...rest]
})
/** Admins can fix the reason a build stopped or cannot start in the server's AI settings. */
const settingsInMenu = computed(() => presentation.value.rows.some((row) => row.kind === 'notice' && row.settingsHint))

type MenuItem = { kind: 'action'; action: StoryGuideAction } | { kind: 'hub' } | { kind: 'settings' }
type MenuEntry = MenuItem & { key: string; separated: boolean }

/** The menu as drawn: a rule after the explainer and before Delete, the Guide Hub page beside its link, the AI settings last before Delete. */
const menuEntries = computed<MenuEntry[]>(() => {
  const entries: MenuEntry[] = []
  const add = (item: MenuItem) => {
    const last = entries.at(-1)
    const separated =
      last !== undefined && ((last.kind === 'action' && last.action === 'howItWorks') || (item.kind === 'action' && item.action === 'delete'))
    entries.push({ ...item, key: item.kind === 'action' ? item.action : item.kind, separated })
  }
  for (const action of menuActions.value) {
    if (action === 'delete' && settingsInMenu.value) add({ kind: 'settings' })
    add({ kind: 'action', action })
    if (action === 'copyLink' && publishedLink.value) add({ kind: 'hub' })
  }
  if (settingsInMenu.value && !menuActions.value.includes('delete')) add({ kind: 'settings' })
  return entries
})
const hasMenu = computed(() => menuEntries.value.length > 0 || builtNote.value !== null)
const shown = computed(() => reader.value !== null || presentation.value.rows.length > 0 || hasMenu.value)
const busy = computed(() => pending.value !== null)

const ICONS = {
  build: Sparkles,
  update: ArrowUpCircle,
  rebuild: RotateCcw,
  retry: RefreshCw,
  keepBuilding: Play,
  resume: Play,
  cancelBuild: XCircle,
  dismiss: X,
  delete: Trash2,
  useOffer: Check,
  skipOffer: X,
  restore: Undo2,
  export: Upload,
  import: Download,
  decideImport: Scale,
  howItWorks: Smartphone,
  publish: CloudUpload,
  copyLink: Copy,
} as const

const TILE_ICONS: Record<StoryGuideCardIcon, LucideIcon> = {
  galaxy: Galaxy,
  sparkles: Sparkles,
  download: Download,
  ban: Ban,
  copy: Copy,
  clock: Clock,
  pause: Pause,
  alert: TriangleAlert,
  loader: Loader2,
}

const TILE_TONES: Record<StoryGuideCardTone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  primary: 'bg-primary/14 text-primary ring-1 ring-inset ring-primary/30',
  warning: 'bg-warning/15 text-warning ring-1 ring-inset ring-warning/30',
  destructive: 'bg-destructive/14 text-destructive ring-1 ring-inset ring-destructive/30',
}

const DOTS: Record<StoryGuideCardDot, string> = {
  ready: 'bg-[var(--pill-success)]',
  building: 'bg-primary',
  update: 'bg-warning',
}

/** The icons the strip's own buttons carry; the ones that stop or dismiss carry none. */
const STRIP_ICONS: Partial<Record<StoryGuideAction, LucideIcon>> = {
  keepBuilding: Play,
  resume: Play,
  retry: RefreshCw,
  import: Download,
}

function isDestructive(action: StoryGuideAction): boolean {
  return DESTRUCTIVE_STORY_GUIDE_ACTIONS.has(action)
}

function stripVariant(action: StoryGuideAction): ButtonVariants['variant'] {
  if (isDestructive(action)) return 'destructive-outline'
  return action === 'dismiss' ? 'ghost' : 'outline'
}

function stripLabel(action: StoryGuideAction, tryNow: boolean): string {
  if (action === 'retry' && tryNow) return t('book.detail.storyGuide.card.tryNow')
  if (action === 'import') return t('book.detail.storyGuide.card.importGuide')
  return storyGuideActionLabel(action)
}

function percent(fraction: number): number {
  return Math.round(fraction * 100)
}

function progressLabel(fraction: number): string {
  return formatPercent(fraction)
}

async function copyPublishedLink() {
  const link = publishedLink.value
  if (link && (await copyToClipboard(link))) toast.success(t('book.detail.storyGuide.publish.copied'))
}

/** Asks first when the action has a confirmation; Try again and Dismiss go straight through. */
function request(action: StoryGuideAction, from: HTMLElement | null) {
  if (isStoryGuideClientAction(action)) {
    opener.value = from
    if (action === 'export') exporting.value = true
    else if (action === 'import') importFlow.start()
    else if (action === 'howItWorks') howOpen.value = true
    else if (action === 'publish') publishing.value = true
    else if (action === 'copyLink') void copyPublishedLink()
    else if (status.value?.pendingImport) importFlow.resume(status.value.pendingImport.id)
    return
  }
  const confirmation = storyGuideConfirmation(action, status.value)
  if (!confirmation) {
    void perform(action)
    return
  }
  opener.value = from
  confirming.value = confirmation
}

function control(event: Event): HTMLElement | null {
  return event.currentTarget instanceof HTMLElement ? event.currentTarget : null
}

/** A menu item is gone once the menu closes, so its confirmation hands focus back to the menu button. */
function handleMenuAction(action: StoryGuideAction) {
  request(action, menuTrigger.value)
}

function handleRowAction(action: StoryGuideAction, event: Event) {
  request(action, control(event))
}

function handleBuild(event: Event) {
  request('build', control(event))
}

function handleUpdate(event: Event) {
  request('update', control(event))
}

function handleImport(event: Event) {
  request('import', control(event))
}

function handleDecideImport(event: Event) {
  request('decideImport', control(event))
}

function handleHowItWorks(event: Event) {
  request('howItWorks', control(event))
}

function handleRestore() {
  void perform('restore')
}

function handleCloseExport() {
  exporting.value = false
}

function handleCloseHow() {
  howOpen.value = false
}

function handleClosePublish() {
  publishing.value = false
  publicationRead.value += 1
}

function handleUseOffer() {
  void perform('useOffer')
}

function handleSkipOffer() {
  void perform('skipOffer')
}

/** The control that asked, or the menu button when a finished action took that control away. */
function returnFocus(): HTMLElement | null {
  if (opener.value?.isConnected) return opener.value
  return menuTrigger.value?.isConnected ? menuTrigger.value : null
}

/** An import can take the button away that opened it, but the card always has its menu then. */
function returnFocusToMenu(): HTMLElement | null {
  return menuTrigger.value
}

async function handleChoice(choice: StoryGuideConfirmationChoice) {
  if (!choice.action) return
  busyChoice.value = choice.id
  try {
    await perform(choice.action, choice.fixes, choice.copies)
  } finally {
    busyChoice.value = null
    confirming.value = null
  }
}

function handleCloseConfirmation() {
  confirming.value = null
}
</script>

<template>
  <section
    v-if="shown"
    class="rounded-xl border border-border bg-card px-3 py-2.5"
    :aria-labelledby="headingId"
    :data-state="view.state"
    data-testid="story-guide-card"
  >
    <div class="flex min-h-[34px] items-center gap-2.5">
      <span
        class="relative flex size-[34px] shrink-0 items-center justify-center rounded-[10px]"
        :class="TILE_TONES[view.tone]"
        :data-tone="view.tone"
        aria-hidden="true"
        data-testid="story-guide-tile"
      >
        <component :is="TILE_ICONS[view.icon]" class="size-[17px]" :class="view.spin ? 'animate-spin motion-reduce:animate-none' : ''" />
        <span
          v-if="view.orbit"
          class="absolute -inset-px animate-spin rounded-[11px] border-[1.5px] border-transparent border-t-primary border-e-primary/45 motion-reduce:animate-none"
          data-testid="story-guide-orbit"
        />
        <span
          v-if="view.pip"
          class="absolute -end-[3px] -top-[3px] size-[9px] rounded-full bg-warning ring-2 ring-card"
          data-testid="story-guide-pip"
        />
      </span>

      <div class="min-w-0 flex-1" :title="view.detail ?? undefined">
        <h3 :id="headingId" class="truncate text-[13.5px] leading-4 font-semibold tracking-tight text-foreground">
          {{ t('book.detail.storyGuide.title') }}
        </h3>
        <div :aria-live="view.live ? 'polite' : 'off'" aria-atomic="true">
          <p class="mt-0.5 flex items-center gap-1.5 text-[11.5px] leading-[14px] text-muted-foreground" data-testid="story-guide-status">
            <span v-if="view.dot" class="size-1.5 shrink-0 rounded-full" :class="DOTS[view.dot]" :data-dot="view.dot" aria-hidden="true" />
            <span class="truncate tabular-nums" :data-testid="view.lineTestId ?? undefined">{{ view.line }}</span>
          </p>
          <Popover v-if="view.why && offerRow">
            <PopoverTrigger as-child>
              <button
                type="button"
                class="mt-px block max-w-full truncate rounded-sm text-start text-[11.5px] leading-[14px] text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                data-testid="story-guide-why"
              >
                {{ view.why }}
              </button>
            </PopoverTrigger>
            <PopoverContent align="start" class="w-64 p-3 text-[12.5px] leading-snug" data-testid="story-guide-offer-detail">
              <p class="text-foreground"><StoryGuideCopyName :copy="offerRow.from" says="offer" /></p>
              <p class="mt-1.5 text-muted-foreground">{{ storyGuideOfferDetail(offerRow) }}</p>
            </PopoverContent>
          </Popover>
          <p v-else-if="view.why" class="mt-px truncate text-[11.5px] leading-[14px] text-foreground tabular-nums" data-testid="story-guide-why">
            {{ view.why }}
          </p>
          <p v-if="view.detail" class="sr-only">{{ view.detail }}</p>
        </div>
      </div>

      <button
        v-if="view.state === 'readerReady'"
        type="button"
        class="-my-1 -me-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :aria-label="t('book.detail.storyGuide.info')"
        :title="t('book.detail.storyGuide.actions.howItWorks')"
        data-testid="story-guide-info"
        @click="handleHowItWorks"
      >
        <Info class="size-4" aria-hidden="true" />
      </button>
      <DropdownMenu v-if="hasMenu">
        <DropdownMenuTrigger as-child>
          <button
            ref="menuTrigger"
            type="button"
            class="-my-1 -me-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-muted"
            :aria-label="t('book.detail.storyGuide.menu')"
            :disabled="busy"
            data-testid="story-guide-menu"
          >
            <Ellipsis class="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="min-w-56 max-w-[min(18rem,calc(100vw-2rem))]">
          <div v-if="builtNote" class="px-2 pt-1.5 pb-2 text-[11px] leading-snug text-muted-foreground" data-testid="story-guide-built">
            <p v-if="builtLine" class="text-xs font-semibold text-foreground tabular-nums">{{ builtLine }}</p>
            <ul
              v-if="builtModels.length > 0"
              class="mt-0.5 font-mono break-all"
              :aria-label="t('book.detail.storyGuide.models')"
              data-testid="story-guide-models"
            >
              <li v-for="model in builtModels" :key="model">{{ model }}</li>
            </ul>
            <p v-if="importedLine" class="mt-0.5 tabular-nums" data-testid="story-guide-imported">{{ importedLine }}</p>
            <p v-if="origin && origin.book === null" class="mt-0.5" data-testid="story-guide-from">{{ origin.text }}</p>
          </div>
          <DropdownMenuItem v-if="origin && origin.book !== null" as-child>
            <RouterLink :to="{ name: 'book-detail', params: { bookId: origin.book } }" data-testid="story-guide-from">
              <BookOpen aria-hidden="true" />
              {{ origin.text }}
            </RouterLink>
          </DropdownMenuItem>
          <DropdownMenuSeparator v-if="builtNote && menuEntries.length > 0" />
          <template v-for="entry in menuEntries" :key="entry.key">
            <DropdownMenuSeparator v-if="entry.separated" />
            <DropdownMenuItem v-if="entry.kind === 'hub'" as-child>
              <a :href="publishedLink ?? undefined" target="_blank" rel="noopener noreferrer" data-testid="story-guide-published">
                <ExternalLink aria-hidden="true" />
                {{ t('book.detail.storyGuide.card.openOnGuideHub') }}
              </a>
            </DropdownMenuItem>
            <DropdownMenuItem v-else-if="entry.kind === 'settings'" as-child>
              <RouterLink :to="{ name: 'settings-admin-ai' }" data-testid="story-guide-settings-hint">
                <Settings aria-hidden="true" />
                {{ t('book.detail.storyGuide.card.aiSettings') }}
              </RouterLink>
            </DropdownMenuItem>
            <DropdownMenuItem
              v-else
              :variant="isDestructive(entry.action) ? 'destructive' : 'default'"
              :data-action="entry.action"
              @select="handleMenuAction(entry.action)"
            >
              <component :is="ICONS[entry.action]" aria-hidden="true" />
              {{ storyGuideActionLabel(entry.action) }}
            </DropdownMenuItem>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>

    <template v-if="strip">
      <div v-if="strip.kind === 'build'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-build-card">
        <Button size="sm" class="shrink-0" :disabled="busy" data-testid="story-guide-build" @click="handleBuild">
          <Loader2 v-if="pending === 'build'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Sparkles v-else aria-hidden="true" />
          {{ t('book.detail.storyGuide.build') }}
        </Button>
        <span
          v-if="strip.note"
          class="ms-auto min-w-0 truncate text-[11px] tabular-nums text-muted-foreground"
          :title="strip.noteTitle ?? undefined"
          data-testid="story-guide-estimate"
        >
          {{ strip.note }}
        </span>
      </div>

      <div v-else-if="strip.kind === 'importCard'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-import-card">
        <Button size="sm" variant="outline" class="shrink-0" :disabled="busy" data-testid="story-guide-import" @click="handleImport">
          <Download aria-hidden="true" />
          {{ t('book.detail.storyGuide.card.importGuide') }}
        </Button>
        <RouterLink
          v-if="strip.row.settingsHint"
          :to="{ name: 'settings-admin-ai' }"
          class="ms-auto shrink-0 rounded-sm text-[11px] font-semibold text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          :title="t('book.detail.storyGuide.import.settingsHint')"
        >
          {{ t('book.detail.storyGuide.card.setUpAi') }}
        </RouterLink>
      </div>

      <div v-else-if="strip.kind === 'notice'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-notice">
        <Button
          v-for="action in strip.row.actions"
          :key="action"
          size="sm"
          class="shrink-0"
          :variant="stripVariant(action)"
          :disabled="busy"
          :data-action="action"
          @click="handleRowAction(action, $event)"
        >
          <Loader2 v-if="pending === action" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <component :is="STRIP_ICONS[action]" v-else-if="STRIP_ICONS[action]" aria-hidden="true" />
          {{ stripLabel(action, strip.tryNow) }}
        </Button>
        <span
          v-if="strip.note"
          class="ms-auto min-w-0 truncate text-[11px] text-muted-foreground"
          :role="strip.still ? 'status' : undefined"
          :data-testid="strip.still ? 'story-guide-still' : undefined"
        >
          {{ strip.note }}
        </span>
      </div>

      <div v-else-if="strip.kind === 'progress'" class="mt-2.5" data-testid="story-guide-progress">
        <div
          v-if="strip.row.fraction !== null"
          class="h-[5px] overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent(strip.row.fraction)"
          :aria-valuetext="progressLabel(strip.row.fraction)"
          :aria-label="strip.phaseFull"
        >
          <div
            class="h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none"
            :style="{ width: `${percent(strip.row.fraction)}%` }"
          />
        </div>
        <p class="mt-1.5 flex items-center justify-between gap-2.5 text-[11px] leading-[14px] tabular-nums text-muted-foreground">
          <span class="min-w-0 truncate" :title="strip.phaseFull">{{ strip.phase }}</span>
          <span v-if="strip.timeLeft" class="shrink-0">{{ strip.timeLeft }}</span>
        </p>
      </div>

      <div v-else-if="strip.kind === 'update'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-update">
        <Button size="sm" variant="outline" class="shrink-0" :disabled="busy" data-action="update" @click="handleUpdate">
          <Loader2 v-if="pending === 'update'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <ArrowUpCircle v-else aria-hidden="true" />
          {{ t('book.detail.storyGuide.update') }}
        </Button>
        <span v-if="strip.note" class="ms-auto min-w-0 truncate text-[11px] tabular-nums text-muted-foreground" :title="strip.noteTitle ?? undefined">
          {{ strip.note }}
        </span>
      </div>

      <div v-else-if="strip.kind === 'offer'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-offer">
        <Button size="sm" class="shrink-0" :disabled="busy" data-action="useOffer" @click="handleUseOffer">
          <Loader2 v-if="pending === 'useOffer'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('book.detail.storyGuide.offer.use') }}
        </Button>
        <Button size="sm" variant="ghost" class="shrink-0" :disabled="busy" data-action="skipOffer" @click="handleSkipOffer">
          <Loader2 v-if="pending === 'skipOffer'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('book.detail.storyGuide.offer.skip') }}
        </Button>
      </div>

      <div v-else-if="strip.kind === 'pendingImport'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-pending-import">
        <Button size="sm" variant="outline" class="shrink-0" :disabled="busy" data-action="decideImport" @click="handleDecideImport">
          <Scale aria-hidden="true" />
          {{ t(strip.row.hasGuide ? 'book.detail.storyGuide.import.compare' : 'book.detail.storyGuide.import.decide') }}
        </Button>
        <span class="ms-auto min-w-0 truncate text-[11px] text-muted-foreground">{{ strip.note }}</span>
      </div>

      <div v-else-if="strip.kind === 'previous'" class="mt-2.5 flex items-center gap-2" data-testid="story-guide-previous">
        <Button size="sm" variant="outline" class="shrink-0" :disabled="busy" data-action="restore" @click="handleRestore">
          <Loader2 v-if="pending === 'restore'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Undo2 v-else aria-hidden="true" />
          {{ storyGuideActionLabel('restore') }}
        </Button>
      </div>

      <StoryGuideCounts v-else-if="strip.kind === 'counts'" :counts="counts" />
    </template>

    <StoryGuideConfirmDialog
      :confirmation="confirming"
      :busy-choice="busyChoice"
      :return-focus="returnFocus"
      @choose="handleChoice"
      @close="handleCloseConfirmation"
    />
    <StoryGuideExportDialog
      :open="exporting"
      :book-id="bookId"
      :file-id="fileId"
      :book-title="title"
      :return-focus="returnFocus"
      @close="handleCloseExport"
    />
    <StoryGuideImportDialog :flow="importFlow" :book-title="title" :return-focus="returnFocusToMenu" />
    <StoryGuideHowDialog :open="howOpen" :description="howDescription" :counts="counts" :return-focus="returnFocus" @close="handleCloseHow" />
    <StoryGuidePublishDialog
      v-if="publishing && guide"
      :open="publishing"
      :book-id="bookId"
      :file-id="fileId"
      :built-at="guide.builtAt"
      :book-title="title"
      :counts="counts"
      :return-focus="returnFocus"
      @close="handleClosePublish"
    />
  </section>
</template>
