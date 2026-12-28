<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Headphones, ListMusic, LoaderCircle, Maximize2, Pause, Play, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatNumber } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { useAudiobookUpNext } from '../composables/useAudiobookUpNext'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'
import { useJumpUndoToast } from '../composables/useJumpUndoToast'
import { setNowPlayingClearance } from '../composables/useNowPlayingSlot'
import { formatClock } from '../lib/timeline'
import PlayerChapterBar from './PlayerChapterBar.vue'
import PlayerTransport from './PlayerTransport.vue'
import RemoteButton from './RemoteButton.vue'
import SkipButton from './SkipButton.vue'
import SleepControl from './SleepControl.vue'
import SpeedControl from './SpeedControl.vue'
import UpNextList from './UpNextList.vue'
import VolumeControl from './VolumeControl.vue'

const props = withDefaults(defineProps<{ floating?: boolean }>(), { floating: false })
const { t } = useI18n()
const router = useRouter()
const player = useAudiobookPlayer()
const upNext = useAudiobookUpNext()
const { isReaderFooterVisible } = useTtsMiniPlayerUi()
const root = ref<HTMLElement | null>(null)
const coverFailed = ref(false)
let observer: ResizeObserver | null = null

const session = computed(() => player.session.value)
const placement = computed(() => {
  if (!props.floating) return 'w-full'
  const above = isReaderFooterVisible.value ? 'bottom-[calc(1rem+2.5rem)] sm:bottom-[calc(1rem+2.75rem)]' : 'bottom-4'
  return `fixed left-1/2 z-50 w-[min(480px,calc(100vw-16px))] -translate-x-1/2 transition-[bottom] duration-300 motion-reduce:transition-none ${above}`
})
const visible = computed(() => session.value !== null && player.status.value !== 'idle')
const title = computed(() => session.value?.title || t('audioPlayer.untitled'))
const subtitle = computed(() => {
  if (player.status.value === 'loading') return t('audioPlayer.loading')
  if (player.errorCode.value) return t('audioPlayer.dock.error')
  const chapter = player.chapter.value
  if (chapter) return t('audioPlayer.dock.subtitle', { chapter: chapter.title, time: formatClock(player.chapterLeftWall.value) })
  return t('audioPlayer.progress.left', { time: formatClock(player.bookLeftWall.value) })
})
const elapsed = computed(() => formatClock(player.chapterElapsed.value))
const remaining = computed(() =>
  t('audioPlayer.progress.remaining', { time: formatClock(Math.max(0, player.chapterLength.value - player.chapterElapsed.value)) }),
)
const chapterFill = computed(() => (player.chapterLength.value > 0 ? (player.chapterElapsed.value / player.chapterLength.value) * 100 : 0))
const upNextCount = computed(() => upNext.items.value.filter((item) => item.bookId !== session.value?.bookId).length)
const upNextLabel = computed(() => t('audioPlayer.dock.upNext', { count: upNextCount.value }))
const playLabel = computed(() => (player.isPlaying.value ? t('audioPlayer.controls.pause') : t('audioPlayer.controls.play')))
const disabled = computed(() => player.status.value !== 'ready' || player.errorCode.value === 'unsupported')
const openLabel = computed(() => t('audioPlayer.dock.open', { title: title.value }))

function openPlayer() {
  const current = session.value
  if (!current) return
  void router.push({
    name: 'reader',
    params: { bookId: String(current.bookId), fileId: String(current.fileId) },
    query: { format: current.format, ...(player.peek.value ? { mode: 'peek' } : {}) },
  })
}
function handleOpen() {
  openPlayer()
}
function handleToggle() {
  player.toggle()
}
function handleSkipForward() {
  player.skipForward()
}
function handleClose() {
  void player.close({ forget: true })
}
function handleCoverError() {
  coverFailed.value = true
}
function measure() {
  setNowPlayingClearance(visible.value ? root.value : null)
}

watch(
  () => session.value?.bookId,
  () => {
    coverFailed.value = false
  },
)
watch([visible, placement], () => void nextTick(measure))
watch(root, (element) => {
  observer?.disconnect()
  if (element && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(measure)
    observer.observe(element)
  }
  measure()
})

useJumpUndoToast()
onMounted(() => {
  window.addEventListener('resize', measure)
  // Only the shell's bar brings back the last book after a reload: a reader page stays uncluttered.
  if (!props.floating) void player.restore()
})
onBeforeUnmount(() => {
  observer?.disconnect()
  window.removeEventListener('resize', measure)
  setNowPlayingClearance(null)
})
</script>

<template>
  <Transition name="dock" @after-enter="measure">
    <div
      v-if="visible"
      ref="root"
      role="region"
      :aria-label="t('audioPlayer.dock.label')"
      data-testid="audiobook-dock"
      :class="placement"
      @transitionend.self="measure"
    >
      <div v-if="!props.floating" class="hidden h-20 items-center gap-4 rounded-[10px] border border-border bg-card px-4 shadow-xl md:flex lg:gap-5">
        <button
          type="button"
          :aria-label="openLabel"
          class="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="handleOpen"
        >
          <img
            v-if="session?.thumbUrl && !coverFailed"
            :src="session.thumbUrl"
            alt=""
            class="size-[52px] shrink-0 rounded-md object-cover"
            @error="handleCoverError"
          />
          <span v-else class="flex size-[52px] shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
            <Headphones class="size-5" />
          </span>
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="flex min-w-0 items-center gap-2">
              <span class="truncate text-sm font-semibold text-foreground" :title="title">{{ title }}</span>
              <span v-if="player.peek.value" class="shrink-0 rounded border border-border px-1.5 text-[10px] font-medium text-muted-foreground">{{
                t('reader.peek.badge')
              }}</span>
            </span>
            <span class="truncate text-xs text-muted-foreground tabular-nums" :title="subtitle">{{ subtitle }}</span>
          </span>
        </button>

        <div class="flex shrink-0 flex-col items-center gap-1">
          <PlayerTransport size="sm" />
          <div class="flex w-[min(480px,34vw)] items-center gap-2.5 text-[11px] text-muted-foreground tabular-nums">
            <span aria-hidden="true">{{ elapsed }}</span>
            <PlayerChapterBar class="flex-1 [&_input]:my-1" :labels="false" />
            <span aria-hidden="true">{{ remaining }}</span>
          </div>
        </div>

        <div class="flex min-w-0 flex-1 items-center justify-end gap-0.5">
          <SpeedControl variant="compact" />
          <SleepControl variant="icon" />
          <Popover>
            <PopoverTrigger as-child>
              <button
                type="button"
                :aria-label="upNextLabel"
                :title="upNextLabel"
                class="relative inline-flex size-[34px] shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ListMusic class="size-[18px]" aria-hidden="true" />
                <span
                  v-if="upNextCount"
                  aria-hidden="true"
                  class="absolute end-0 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground tabular-nums"
                  >{{ formatNumber(upNextCount) }}</span
                >
              </button>
            </PopoverTrigger>
            <PopoverContent class="flex max-h-[min(560px,60svh)] w-96 flex-col gap-2 p-3" side="top" align="end" :side-offset="12">
              <h3 class="px-1 text-sm font-semibold text-foreground">{{ t('audioPlayer.panel.upNext') }}</h3>
              <UpNextList />
            </PopoverContent>
          </Popover>
          <VolumeControl class="hidden xl:flex" width="w-16" />
          <RemoteButton size="sm" />
          <button
            type="button"
            :aria-label="openLabel"
            :title="t('audioPlayer.dock.openShort')"
            class="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="handleOpen"
          >
            <Maximize2 class="size-[18px]" aria-hidden="true" />
          </button>
          <button
            type="button"
            :aria-label="t('audioPlayer.settings.closePlayer')"
            :title="t('audioPlayer.settings.closePlayer')"
            class="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="handleClose"
          >
            <X class="size-[18px]" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        class="relative h-16 items-center gap-2.5 overflow-hidden rounded-xl border border-border bg-card ps-2.5 pe-2 shadow-2xl"
        :class="props.floating ? 'flex' : 'flex md:hidden'"
      >
        <span aria-hidden="true" class="absolute start-0 top-0 h-0.5 bg-primary" :style="{ width: `${chapterFill}%` }" />
        <button
          type="button"
          :aria-label="openLabel"
          class="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="handleOpen"
        >
          <img
            v-if="session?.thumbUrl && !coverFailed"
            :src="session.thumbUrl"
            alt=""
            class="size-11 shrink-0 rounded-md object-cover"
            @error="handleCoverError"
          />
          <span v-else class="flex size-11 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
            <Headphones class="size-5" />
          </span>
          <span class="flex min-w-0 flex-col gap-0.5">
            <span class="truncate text-sm font-semibold text-foreground">{{ title }}</span>
            <span class="truncate text-xs text-muted-foreground tabular-nums">{{ subtitle }}</span>
          </span>
        </button>
        <button
          type="button"
          :aria-label="playLabel"
          :disabled="disabled"
          class="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground text-background shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          @click="handleToggle"
        >
          <LoaderCircle
            v-if="player.isBuffering.value && !player.errorCode.value"
            class="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <Pause v-else-if="player.isPlaying.value" class="size-4 fill-current" aria-hidden="true" />
          <Play v-else class="ms-0.5 size-4 fill-current" aria-hidden="true" />
        </button>
        <SkipButton direction="forward" :seconds="player.skipForwardSeconds.value" size="md" @press="handleSkipForward" />
        <template v-if="props.floating">
          <div class="hidden shrink-0 items-center gap-0.5 sm:flex">
            <SpeedControl variant="compact" />
            <SleepControl variant="icon" />
          </div>
          <button
            type="button"
            :aria-label="t('audioPlayer.settings.closePlayer')"
            :title="t('audioPlayer.settings.closePlayer')"
            class="inline-flex size-[34px] shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @click="handleClose"
          >
            <X class="size-[18px]" aria-hidden="true" />
          </button>
        </template>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.dock-enter-active,
.dock-leave-active {
  transition:
    opacity 0.25s ease,
    translate 0.25s ease;
}
.dock-enter-from,
.dock-leave-to {
  translate: 0 100%;
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .dock-enter-active,
  .dock-leave-active {
    transition: none;
  }
}
</style>
