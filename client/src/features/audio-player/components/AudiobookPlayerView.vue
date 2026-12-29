<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { AlertCircle, BookmarkPlus, ChevronDown, Headphones, List, ListMusic, LoaderCircle, RotateCcw } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { formatList } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import type { AudioBookmark } from '../composables/useAudioBookmarks'
import { useAudiobookUpNext } from '../composables/useAudiobookUpNext'
import { usePlayerFormat } from '../composables/usePlayerFormat'
import { usePlayerShortcuts } from '../composables/usePlayerShortcuts'
import { useJumpUndoToast } from '../composables/useJumpUndoToast'
import { registerFullPlayer } from '../composables/useNowPlayingSlot'
import type { PlayerPanelTab } from '../lib/player-options'
import { formatClock } from '../lib/timeline'
import BookmarkEditDialog from './BookmarkEditDialog.vue'
import PlayerBookLine from './PlayerBookLine.vue'
import PlayerChapterBar from './PlayerChapterBar.vue'
import PlayerEndCard from './PlayerEndCard.vue'
import PlayerHandoffCard from './PlayerHandoffCard.vue'
import PlayerPanel from './PlayerPanel.vue'
import PlayerSettingsPopover from './PlayerSettingsPopover.vue'
import PlayerTransport from './PlayerTransport.vue'
import RemoteButton from './RemoteButton.vue'
import ShortcutsDialog from './ShortcutsDialog.vue'
import SleepControl from './SleepControl.vue'
import SpeedControl from './SpeedControl.vue'
import VolumeControl from './VolumeControl.vue'

const props = defineProps<{ bookId: number; fileId: number; peekMode?: boolean }>()
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const format = usePlayerFormat()
const player = useAudiobookPlayer()
const upNext = useAudiobookUpNext()

const panelTab = ref<PlayerPanelTab>('chapters')
const sheetOpen = ref(false)
const shortcutsOpen = ref(false)
const noteFor = ref<AudioBookmark | null>(null)
const coverFailed = ref(false)

const session = computed(() => player.session.value)
const ready = computed(() => player.status.value === 'ready' && session.value?.bookId === props.bookId)
const loading = computed(() => player.status.value === 'loading' || (player.status.value === 'ready' && session.value?.bookId !== props.bookId))
const loadFailed = computed(() => player.status.value === 'error' && !loading.value)
const title = computed(() => session.value?.title || t('audioPlayer.untitled'))
const byline = computed(() => {
  const current = session.value
  if (!current) return ''
  const authors = current.authors.length ? formatList(current.authors) : ''
  const narrators = current.narrators.length ? formatList(current.narrators) : ''
  if (authors && narrators) return t('audioPlayer.byline.authorsNarrators', { authors, narrators })
  if (narrators) return t('audioPlayer.byline.narrators', { narrators })
  return authors
})
const series = computed(() => (session.value?.seriesName ? t('audioPlayer.byline.series', { series: session.value.seriesName }) : ''))
const chapterTitle = computed(() => player.chapter.value?.title ?? title.value)
const chapterLeft = computed(() =>
  t('audioPlayer.progress.leftAtSpeed', { time: formatClock(player.chapterLeftWall.value), speed: format.speed(player.speed.value) }),
)
const unsupportedMessage = computed(() => {
  const formatName = (player.assets.value[0]?.format ?? '').toUpperCase()
  return t('audioPlayer.errors.unsupported', { format: formatName })
})
const errorMessage = computed(() => {
  switch (player.errorCode.value) {
    case 'noAudio':
      return t('audioPlayer.errors.noAudio')
    case 'unsupported':
      return unsupportedMessage.value
    case 'playback':
      return t('audioPlayer.errors.playback')
    case 'load':
      return t('audioPlayer.errors.load')
    default:
      return ''
  }
})
const canRetry = computed(() => player.errorCode.value === 'playback' || player.errorCode.value === 'load')

function readAt(): number | null {
  const raw = route.query.at
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null
  const query = { ...route.query }
  delete query.at
  void router.replace({ name: 'reader', params: route.params, query })
  return Number(value)
}

function openBook() {
  coverFailed.value = false
  void player.open(props.bookId, props.fileId, { atMs: readAt(), peek: props.peekMode === true })
}

function minimize() {
  const back = (window.history.state as { back?: unknown } | null)?.back
  if (typeof back === 'string' && back.length > 0) router.back()
  else void router.replace({ name: 'book-detail', params: { bookId: String(props.bookId) } })
}

function handleMinimize() {
  minimize()
}
function handleCoverError() {
  coverFailed.value = true
}
function handleRetry() {
  if (player.errorCode.value === 'load') openBook()
  else player.retry()
}
async function handleStartTracking() {
  player.startTracking()
  const query = { ...route.query }
  delete query.mode
  await router.replace({ name: 'reader', params: route.params, query })
}

async function addBookmark() {
  if (!ready.value) return
  const at = player.position.value
  const name = player.chapter.value
    ? t('audioPlayer.bookmarks.defaultTitle', { chapter: player.chapter.value.title, time: formatClock(at) })
    : formatClock(at)
  try {
    const bookmark = await player.addBookmark(name)
    if (!bookmark) throw new Error('bookmark')
    toast.success(t('audioPlayer.bookmarks.added', { time: formatClock(at) }), {
      id: 'audio-player-bookmark',
      action: { label: t('audioPlayer.bookmarks.addNote'), onClick: () => (noteFor.value = bookmark) },
      cancel: { label: t('common.undo'), onClick: () => void player.removeBookmark(bookmark.id) },
    })
  } catch {
    toast.error(t('audioPlayer.bookmarks.addFailed'))
  }
}
function handleAddBookmark() {
  void addBookmark()
}
function handleNoteCancel() {
  noteFor.value = null
}
async function handleNoteSave(patch: { title: string; note: string | null }) {
  const bookmark = noteFor.value
  noteFor.value = null
  if (!bookmark) return
  if (!(await player.updateBookmark(bookmark.id, patch))) toast.error(t('audioPlayer.bookmarks.saveFailed'))
}

function openSheet(tab: PlayerPanelTab) {
  panelTab.value = tab
  sheetOpen.value = true
}
function handleShowChapters() {
  openSheet('chapters')
}
function handleShowUpNext() {
  openSheet('upNext')
}
function handleShowBookmarks() {
  openSheet('bookmarks')
}
function handleSheetOpen(value: boolean) {
  sheetOpen.value = value
}
function handleShowShortcuts() {
  shortcutsOpen.value = true
}
function handleShortcutsOpen(value: boolean) {
  shortcutsOpen.value = value
}
function handleOpenBookPage() {
  void router.push({ name: 'book-detail', params: { bookId: String(props.bookId) } })
}
function handleOpenSettings() {
  void router.push({ name: 'settings-reader-audio' })
}
async function handleClosePlayer() {
  await player.close({ forget: true })
  minimize()
}
function handleTabChange(tab: PlayerPanelTab) {
  panelTab.value = tab
}

registerFullPlayer()
usePlayerShortcuts({
  enabled: ready,
  onBookmark: addBookmark,
  onMinimize: minimize,
  onHelp: handleShowShortcuts,
})
useJumpUndoToast()

watch(
  () => [props.bookId, props.fileId, props.peekMode] as const,
  () => openBook(),
)
watch(
  () => session.value?.bookId,
  (id, previous) => {
    // The next book took over at the end of this one: the route follows, so a reload opens it.
    if (id && previous && id !== props.bookId && id !== previous) {
      const fileId = player.assets.value[0]?.fileId
      if (fileId)
        void router.replace({
          name: 'reader',
          params: { bookId: String(id), fileId: String(fileId) },
          query: { format: player.assets.value[0]?.format },
        })
    }
  },
)

onMounted(() => {
  openBook()
  void upNext.load()
  void player.checkHandoff(true)
})
onBeforeUnmount(() => {
  sheetOpen.value = false
})
</script>

<template>
  <div class="fixed inset-0 z-30 overflow-clip bg-background text-foreground" data-testid="audiobook-player">
    <img
      v-if="session?.coverUrl && !coverFailed"
      :src="session.coverUrl"
      alt=""
      aria-hidden="true"
      class="pointer-events-none absolute -inset-16 size-[calc(100%+8rem)] max-w-none scale-110 object-cover opacity-55 blur-[70px] saturate-[1.2] motion-reduce:transition-none"
    />
    <div aria-hidden="true" class="pointer-events-none absolute inset-0 bg-background/75" />

    <div class="relative flex h-full">
      <main class="flex min-w-0 flex-1 flex-col">
        <header class="flex h-14 shrink-0 items-center gap-1 px-2 pt-[env(safe-area-inset-top)] sm:h-16 sm:gap-2 sm:px-5">
          <button
            type="button"
            :aria-label="t('audioPlayer.minimize')"
            :title="t('audioPlayer.minimize')"
            class="inline-flex size-11 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-10"
            @click="handleMinimize"
          >
            <ChevronDown class="size-6" aria-hidden="true" />
          </button>
          <div v-if="player.peek.value && ready" class="flex min-w-0 flex-1 items-center gap-2 lg:flex-none">
            <span class="rounded-md border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">{{ t('reader.peek.badge') }}</span>
            <Button size="sm" @click="handleStartTracking">{{ t('audioPlayer.peek.start') }}</Button>
          </div>
          <span v-else class="flex-1 text-center text-[13px] text-muted-foreground lg:flex-none lg:text-start">{{
            t('audioPlayer.nowPlaying')
          }}</span>
          <span class="hidden flex-1 lg:block" />
          <RemoteButton />
          <button
            type="button"
            :aria-label="t('audioPlayer.bookmarks.add')"
            :title="t('audioPlayer.bookmarks.add')"
            :disabled="!ready"
            class="hidden size-10 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 lg:inline-flex"
            @click="handleAddBookmark"
          >
            <BookmarkPlus class="size-5" aria-hidden="true" />
          </button>
          <div class="hidden lg:block">
            <PlayerSettingsPopover
              @show-shortcuts="handleShowShortcuts"
              @open-book="handleOpenBookPage"
              @open-settings="handleOpenSettings"
              @close="handleClosePlayer"
            />
          </div>
        </header>

        <div v-if="loading" class="flex flex-1 items-center justify-center" role="status">
          <LoaderCircle class="size-8 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" />
          <span class="sr-only">{{ t('audioPlayer.loading') }}</span>
        </div>

        <div v-else-if="loadFailed" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center" role="alert">
          <AlertCircle class="size-8 text-destructive" aria-hidden="true" />
          <p class="max-w-md text-sm text-foreground">{{ errorMessage }}</p>
          <Button v-if="canRetry" variant="outline" size="sm" @click="handleRetry">
            <RotateCcw aria-hidden="true" />
            {{ t('audioPlayer.errors.retry') }}
          </Button>
        </div>

        <div
          v-else
          class="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] lg:justify-center lg:px-12 lg:pb-16"
        >
          <PlayerHandoffCard class="mb-4 w-full max-w-[560px]" />

          <div class="relative aspect-square w-full max-w-[min(334px,42svh)] shrink-0 lg:max-w-[min(320px,36svh)]">
            <img
              v-if="session?.coverUrl && !coverFailed"
              :src="session.coverUrl"
              :alt="t('audioPlayer.coverOf', { title })"
              class="size-full rounded-xl object-cover shadow-2xl"
              @error="handleCoverError"
            />
            <div v-else class="flex size-full items-center justify-center rounded-xl bg-muted text-muted-foreground" role="img" :aria-label="title">
              <Headphones class="size-16" aria-hidden="true" />
            </div>
          </div>

          <div class="mt-5 flex w-full max-w-[560px] items-center gap-2 lg:mt-6 lg:block lg:text-center">
            <div class="min-w-0 flex-1">
              <h1 class="text-xl font-bold tracking-tight break-words text-foreground lg:text-2xl">{{ title }}</h1>
              <p class="mt-1 text-sm text-muted-foreground lg:text-[15px]">
                {{ byline
                }}<template v-if="series"
                  ><span class="hidden lg:inline"> · {{ series }}</span></template
                >
              </p>
            </div>
            <button
              type="button"
              :aria-label="t('audioPlayer.bookmarks.add')"
              :title="t('audioPlayer.bookmarks.add')"
              :disabled="!ready"
              class="inline-flex size-11 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 lg:hidden"
              @click="handleAddBookmark"
            >
              <BookmarkPlus class="size-[22px]" aria-hidden="true" />
            </button>
          </div>

          <p
            v-if="errorMessage && !loadFailed"
            class="mt-4 flex max-w-[560px] items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-foreground"
            role="alert"
          >
            <AlertCircle class="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span class="flex-1">{{ errorMessage }}</span>
            <button v-if="canRetry" type="button" class="shrink-0 font-semibold text-primary hover:underline" @click="handleRetry">
              {{ t('audioPlayer.errors.retry') }}
            </button>
          </p>

          <PlayerEndCard class="mt-4 w-full max-w-[560px]" />

          <section class="mt-5 w-full max-w-[560px] lg:mt-7" :aria-label="t('audioPlayer.progress.label')">
            <div class="mb-2 flex items-baseline justify-between gap-3 lg:mb-3">
              <span class="min-w-0 text-[13px] font-semibold break-words text-foreground lg:text-[15px]">{{ chapterTitle }}</span>
              <span class="shrink-0 text-xs text-muted-foreground tabular-nums lg:text-[13px]">{{ chapterLeft }}</span>
            </div>
            <PlayerChapterBar />
            <div class="mt-3 lg:mt-4">
              <PlayerBookLine class="lg:hidden" short />
              <PlayerBookLine class="hidden lg:block" />
            </div>
          </section>

          <PlayerTransport class="mt-6 lg:mt-7" />

          <div class="mt-6 hidden items-center gap-2.5 lg:flex">
            <SpeedControl />
            <SleepControl />
            <VolumeControl />
          </div>

          <div class="mt-auto flex w-full max-w-[420px] justify-between pt-6 lg:hidden">
            <SpeedControl variant="tile" />
            <SleepControl variant="tile" />
            <button
              type="button"
              class="inline-flex h-14 min-w-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              @click="handleShowChapters"
            >
              <List class="size-5" aria-hidden="true" />
              <span class="text-[11px] font-medium text-muted-foreground">{{ t('audioPlayer.panel.chapters') }}</span>
            </button>
            <button
              type="button"
              class="inline-flex h-14 min-w-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              @click="handleShowUpNext"
            >
              <ListMusic class="size-5" aria-hidden="true" />
              <span class="text-[11px] font-medium text-muted-foreground">{{ t('audioPlayer.panel.upNext') }}</span>
            </button>
            <PlayerSettingsPopover
              variant="tile"
              @show-bookmarks="handleShowBookmarks"
              @open-book="handleOpenBookPage"
              @open-settings="handleOpenSettings"
              @close="handleClosePlayer"
            />
          </div>
        </div>
      </main>

      <aside
        v-if="!loadFailed"
        :aria-label="t('audioPlayer.panel.label')"
        class="hidden h-full w-[400px] shrink-0 flex-col border-s border-border/60 bg-card/90 px-4 pt-4 lg:flex xl:w-[440px]"
      >
        <PlayerPanel :tab="panelTab" shortcuts-hint @update:tab="handleTabChange" @show-shortcuts="handleShowShortcuts" />
      </aside>
    </div>

    <Sheet :open="sheetOpen" @update:open="handleSheetOpen">
      <SheetContent side="bottom" class="flex h-[80svh] flex-col gap-3 rounded-t-2xl px-4 pt-5 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <SheetTitle class="sr-only">{{ t('audioPlayer.panel.label') }}</SheetTitle>
        <SheetDescription class="sr-only">{{ title }}</SheetDescription>
        <PlayerPanel class="mt-6" :tab="panelTab" @update:tab="handleTabChange" />
      </SheetContent>
    </Sheet>

    <ShortcutsDialog :open="shortcutsOpen" @update:open="handleShortcutsOpen" />
    <BookmarkEditDialog :bookmark="noteFor" focus-note @save="handleNoteSave" @cancel="handleNoteCancel" />
  </div>
</template>
