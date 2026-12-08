<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import {
  ArrowUpCircle,
  Check,
  CloudUpload,
  Copy,
  Download,
  Ellipsis,
  Galaxy,
  Info,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Scale,
  Smartphone,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
  XCircle,
} from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAuth } from '@/features/auth/composables/useAuth'
import { formatPercent } from '@/i18n/formatters'
import { copyToClipboard } from '@/lib/clipboard'
import { useStoryGuideImport } from '../composables/useStoryGuideImport'
import { useStoryGuideStatus } from '../composables/useStoryGuideStatus'
import { storyGuideConfirmation, type StoryGuideConfirmation, type StoryGuideConfirmationChoice } from '../lib/story-guide-confirmation'
import {
  storyGuideActionLabel,
  storyGuideBuiltShort,
  storyGuideEstimateLine,
  storyGuideHowDescription,
  storyGuideImportedLine,
  storyGuideNoticeSentence,
  storyGuideOfferDetail,
  storyGuidePhaseText,
  storyGuidePreviousText,
  storyGuideProgressTitle,
  storyGuideReadyLine,
} from '../lib/story-guide-copy'
import { storedGuideLink } from '../lib/story-guide-hub'
import {
  DESTRUCTIVE_STORY_GUIDE_ACTIONS,
  isStoryGuideClientAction,
  storyGuideMenu,
  type StoryGuideAction,
  type StoryGuidePhase,
} from '../lib/story-guide-presentation'
import StoryGuideConfirmDialog from './StoryGuideConfirmDialog.vue'
import StoryGuideCopyName from './StoryGuideCopyName.vue'
import StoryGuideCounts from './StoryGuideCounts.vue'
import StoryGuideHowDialog from './StoryGuideHowDialog.vue'
import StoryGuideOrigin from './StoryGuideOrigin.vue'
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

const guide = computed(() => status.value?.guide ?? null)
const counts = computed(() => guide.value?.counts ?? null)
/** A guide to show, to a reader as well as to a manager: the tile header, then what it holds. */
const hasTile = computed(() => reader.value?.kind === 'ready' || presentation.value.builtNote !== null)
const coverage = computed(() => (reader.value?.kind === 'ready' ? reader.value.coverage : (presentation.value.builtNote?.coverage ?? null)))
const readyLine = computed(() => storyGuideReadyLine(coverage.value))
const builtAt = computed(() => {
  const value = guide.value?.builtAt
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date : null
})
const builtShort = computed(() => (presentation.value.builtNote ? storyGuideBuiltShort(presentation.value.builtNote) : null))
const builtModels = computed(() => presentation.value.builtNote?.models ?? [])
const builtFrom = computed(() => presentation.value.builtNote?.from ?? null)
const importedLine = computed(() => (presentation.value.builtNote ? storyGuideImportedLine(presentation.value.builtNote) : null))
const howDescription = computed(() => storyGuideHowDescription(title.value, coverage.value, builtAt.value))
const publishedLink = computed(() => {
  void publicationRead.value
  const built = guide.value?.builtAt
  const id = user.value?.id
  if (!built || id === undefined || !presentation.value.canPublish) return null
  return storedGuideLink(id, props.bookId, fileId.value, built)
})
const menuItems = computed(() => storyGuideMenu(presentation.value, publishedLink.value !== null))
const shown = computed(() => reader.value !== null || presentation.value.rows.length > 0 || menuItems.value.length > 0 || hasTile.value)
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

function isDestructive(action: StoryGuideAction): boolean {
  return DESTRUCTIVE_STORY_GUIDE_ACTIONS.has(action)
}

function phaseText(phase: StoryGuidePhase): string {
  return storyGuidePhaseText(phase)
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
  <section v-if="shown" class="rounded-xl border border-border bg-card px-3.5 py-3" :aria-labelledby="headingId" data-testid="story-guide-card">
    <div class="flex min-h-5 items-center gap-2.5">
      <span
        v-if="hasTile"
        class="flex size-[34px] shrink-0 items-center justify-center rounded-[10px] bg-primary/14 text-primary ring-1 ring-inset ring-primary/30"
        aria-hidden="true"
      >
        <Galaxy class="size-[17px]" />
      </span>
      <div class="min-w-0 flex-1">
        <h3
          :id="headingId"
          :class="
            hasTile
              ? 'text-sm font-semibold leading-tight tracking-tight text-foreground'
              : 'text-[10px] font-semibold uppercase tracking-wider text-muted-foreground'
          "
        >
          {{ t('book.detail.storyGuide.title') }}
        </h3>
        <p v-if="hasTile" class="mt-0.5 text-[11.5px] leading-snug text-muted-foreground" data-testid="story-guide-ready">
          <span class="me-1.5 inline-block size-1.5 rounded-full bg-[var(--pill-success)] align-[1px]" aria-hidden="true" />{{ readyLine }}
        </p>
      </div>
      <button
        v-if="reader?.kind === 'ready'"
        type="button"
        class="-my-1 -me-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('book.detail.storyGuide.info')"
        :title="t('book.detail.storyGuide.actions.howItWorks')"
        data-testid="story-guide-info"
        @click="handleHowItWorks"
      >
        <Info class="size-4" aria-hidden="true" />
      </button>
      <DropdownMenu v-if="menuItems.length > 0 || builtModels.length > 0">
        <DropdownMenuTrigger as-child>
          <button
            ref="menuTrigger"
            type="button"
            class="-my-1 -me-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            :aria-label="t('book.detail.storyGuide.menu')"
            :disabled="busy"
            data-testid="story-guide-menu"
          >
            <Ellipsis class="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" class="min-w-48 max-w-[min(18rem,calc(100vw-2rem))]">
          <template v-for="(action, index) in menuItems" :key="action">
            <DropdownMenuSeparator v-if="index > 0 && menuItems[index - 1] === 'howItWorks'" />
            <DropdownMenuItem :variant="isDestructive(action) ? 'destructive' : 'default'" :data-action="action" @select="handleMenuAction(action)">
              <component :is="ICONS[action]" aria-hidden="true" />
              {{ storyGuideActionLabel(action) }}
            </DropdownMenuItem>
          </template>
          <template v-if="builtModels.length > 0">
            <DropdownMenuSeparator v-if="menuItems.length > 0" />
            <DropdownMenuLabel class="pb-1 text-xs text-muted-foreground">{{ t('book.detail.storyGuide.models') }}</DropdownMenuLabel>
            <ul
              class="space-y-1 px-2 pb-1.5 font-mono text-[11px] leading-snug break-all text-muted-foreground"
              :aria-label="t('book.detail.storyGuide.models')"
              data-testid="story-guide-models"
            >
              <li v-for="model in builtModels" :key="model">{{ model }}</li>
            </ul>
          </template>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>

    <StoryGuideCounts v-if="hasTile" :counts="counts" />

    <div v-if="reader?.kind === 'building'" class="mt-2 flex flex-col gap-1" data-testid="story-guide-reader-building">
      <p class="flex items-center gap-2 text-[13px] text-foreground" role="status">
        <Loader2 class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('book.detail.storyGuide.memberBuilding') }}
      </p>
      <p class="text-[11.5px] leading-snug text-muted-foreground">{{ t('book.detail.storyGuide.memberBuildingHint') }}</p>
    </div>

    <div v-if="presentation.rows.length > 0" class="flex flex-col gap-3" :class="hasTile ? 'mt-3' : 'mt-2'">
      <template v-for="row in presentation.rows" :key="row.kind">
        <div v-if="row.kind === 'buildCard'" data-testid="story-guide-build-card">
          <p class="text-[13px] leading-snug text-muted-foreground">
            {{ t('book.detail.storyGuide.cardSummary') }}
            <button
              type="button"
              class="rounded-sm text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              data-testid="story-guide-how-link"
              @click="handleHowItWorks"
            >
              {{ t('book.detail.storyGuide.howItWorks.link') }}
            </button>
          </p>
          <div class="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <Button size="sm" :disabled="busy" data-testid="story-guide-build" @click="handleBuild">
              <Loader2 v-if="pending === 'build'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <Sparkles v-else aria-hidden="true" />
              {{ t('book.detail.storyGuide.build') }}
            </Button>
            <Button v-if="row.canImport" size="sm" variant="outline" :disabled="busy" data-testid="story-guide-import" @click="handleImport">
              {{ t('book.detail.storyGuide.import.action') }}
            </Button>
            <span
              v-if="storyGuideEstimateLine(row.estimate)"
              class="text-[11px] tabular-nums text-muted-foreground"
              data-testid="story-guide-estimate"
            >
              {{ storyGuideEstimateLine(row.estimate) }}
            </span>
          </div>
        </div>

        <div v-else-if="row.kind === 'importCard'" data-testid="story-guide-import-card">
          <p class="text-[13px] leading-snug text-muted-foreground">{{ t('book.detail.storyGuide.cardSummary') }}</p>
          <p class="mt-1 text-[13px] leading-snug text-muted-foreground">{{ t('book.detail.storyGuide.import.cardHint') }}</p>
          <p v-if="row.settingsHint" class="mt-1 text-[11px] leading-snug">
            <RouterLink
              :to="{ name: 'settings-admin-ai' }"
              class="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('book.detail.storyGuide.import.settingsHint') }}
            </RouterLink>
          </p>
          <Button class="mt-2.5" size="sm" variant="outline" :disabled="busy" data-testid="story-guide-import" @click="handleImport">
            {{ t('book.detail.storyGuide.import.action') }}
          </Button>
        </div>

        <div v-else-if="row.kind === 'pendingImport'" data-testid="story-guide-pending-import">
          <p v-if="row.checking" class="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
            <Loader2 class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ t('book.detail.storyGuide.import.checking') }}
          </p>
          <template v-else>
            <p class="text-[13px] leading-snug text-foreground" role="status">{{ t('book.detail.storyGuide.import.waiting') }}</p>
            <Button class="mt-2.5" size="sm" variant="outline" :disabled="busy" data-action="decideImport" @click="handleDecideImport">
              {{ t(row.hasGuide ? 'book.detail.storyGuide.import.compare' : 'book.detail.storyGuide.import.decide') }}
            </Button>
          </template>
        </div>

        <div v-else-if="row.kind === 'previous'" data-testid="story-guide-previous">
          <p class="text-[13px] leading-snug text-foreground">{{ storyGuidePreviousText(row) }}</p>
          <Button class="mt-2.5" size="sm" variant="outline" :disabled="busy" data-action="restore" @click="handleRestore">
            <Loader2 v-if="pending === 'restore'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ storyGuideActionLabel('restore') }}
          </Button>
        </div>

        <p v-else-if="row.kind === 'checking'" class="flex items-center gap-2 text-[13px] text-muted-foreground" role="status">
          <Loader2 class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('book.detail.storyGuide.checking') }}
        </p>

        <div v-else-if="row.kind === 'waiting'" data-testid="story-guide-waiting">
          <p v-if="row.title !== 'storyGuide'" class="text-[13px] font-medium text-foreground">{{ storyGuideProgressTitle(row.title) }}</p>
          <p class="text-[13px] leading-snug" :class="row.title === 'storyGuide' ? 'text-foreground' : 'text-muted-foreground'">
            {{ t('book.detail.storyGuide.waiting') }}
          </p>
          <p v-if="row.ahead !== null" class="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
            {{ t('book.detail.storyGuide.ahead', { count: row.ahead }) }}
          </p>
        </div>

        <div v-else-if="row.kind === 'progress'" data-testid="story-guide-progress">
          <p v-if="row.title !== 'storyGuide'" class="text-[13px] font-medium text-foreground">{{ storyGuideProgressTitle(row.title) }}</p>
          <div class="flex items-baseline gap-3">
            <p class="min-w-0 flex-1 text-[13px] leading-snug text-muted-foreground tabular-nums">{{ phaseText(row.phase) }}</p>
            <p v-if="row.minutesLeft !== null" class="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {{ t('book.detail.storyGuide.minutesLeft', { count: row.minutesLeft }) }}
            </p>
          </div>
          <div
            v-if="row.fraction !== null"
            class="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="percent(row.fraction)"
            :aria-valuetext="progressLabel(row.fraction)"
            :aria-label="phaseText(row.phase)"
          >
            <div
              class="h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none"
              :style="{ width: `${percent(row.fraction)}%` }"
            />
          </div>
        </div>

        <div v-else-if="row.kind === 'notice'" data-testid="story-guide-notice">
          <p v-if="row.title !== 'storyGuide'" class="text-[13px] font-medium text-foreground">{{ storyGuideProgressTitle(row.title) }}</p>
          <p class="text-[13px] leading-snug text-foreground" role="status">{{ storyGuideNoticeSentence(row.notice) }}</p>
          <p v-if="row.stillTheCase" class="mt-0.5 text-[11px] text-muted-foreground" role="status" data-testid="story-guide-still">
            {{ t('book.detail.storyGuide.stillTheCase') }}
          </p>
          <p v-if="row.settingsHint" class="mt-1 text-[11px] leading-snug" data-testid="story-guide-settings-hint">
            <RouterLink
              :to="{ name: 'settings-admin-ai' }"
              class="text-foreground underline decoration-border underline-offset-2 transition-colors hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {{ t('book.detail.storyGuide.settingsHint') }}
            </RouterLink>
          </p>
          <div v-if="row.actions.length > 0" class="mt-2.5 flex flex-wrap gap-2">
            <Button
              v-for="action in row.actions"
              :key="action"
              size="sm"
              :variant="isDestructive(action) ? 'destructive-outline' : 'outline'"
              :disabled="busy"
              :data-action="action"
              @click="handleRowAction(action, $event)"
            >
              <Loader2 v-if="pending === action" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ storyGuideActionLabel(action) }}
            </Button>
          </div>
        </div>

        <div v-else-if="row.kind === 'update'" class="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="story-guide-update">
          <p class="min-w-0 flex-1 text-[13px] leading-snug text-foreground">{{ t('book.detail.storyGuide.updateAvailable') }}</p>
          <Button size="sm" variant="outline" :disabled="busy" @click="handleUpdate">
            <Loader2 v-if="pending === 'update'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            {{ t('book.detail.storyGuide.update') }}
          </Button>
        </div>

        <div v-else-if="row.kind === 'offer'" data-testid="story-guide-offer">
          <p class="text-[13px] leading-snug text-foreground">
            <StoryGuideCopyName :copy="row.from" says="offer" />
          </p>
          <p class="mt-0.5 text-[13px] leading-snug text-muted-foreground">{{ storyGuideOfferDetail(row) }}</p>
          <div class="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" :disabled="busy" data-action="useOffer" @click="handleUseOffer">
              <Loader2 v-if="pending === 'useOffer'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t('book.detail.storyGuide.offer.use') }}
            </Button>
            <Button size="sm" variant="outline" :disabled="busy" data-action="skipOffer" @click="handleSkipOffer">
              <Loader2 v-if="pending === 'skipOffer'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              {{ t('book.detail.storyGuide.offer.skip') }}
            </Button>
          </div>
        </div>
      </template>
    </div>

    <div
      v-if="presentation.builtNote"
      class="mt-2.5 grid gap-px text-[11px] leading-snug text-muted-foreground tabular-nums"
      data-testid="story-guide-built"
    >
      <p v-if="builtShort">
        {{ builtShort }}
        <template v-if="publishedLink">
          ·
          <a
            :href="publishedLink"
            target="_blank"
            rel="noopener noreferrer"
            class="rounded-sm text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            data-testid="story-guide-published"
            >{{ t('book.detail.storyGuide.onGuideHub') }}</a
          >
        </template>
      </p>
      <StoryGuideOrigin v-if="builtFrom" class="block" :from="builtFrom" />
      <p v-if="importedLine" data-testid="story-guide-imported">{{ importedLine }}</p>
    </div>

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
