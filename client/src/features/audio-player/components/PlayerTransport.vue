<script setup lang="ts">
import { computed } from 'vue'
import { LoaderCircle, Pause, Play, SkipBack, SkipForward } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import SkipButton from './SkipButton.vue'

const props = withDefaults(defineProps<{ size?: 'lg' | 'md' | 'sm'; chapterButtons?: boolean }>(), { size: 'lg', chapterButtons: true })
const { t } = useI18n()
const player = useAudiobookPlayer()

const showSpinner = computed(() => player.isBuffering.value && !player.errorCode.value)
const playLabel = computed(() => (player.isPlaying.value ? t('audioPlayer.controls.pause') : t('audioPlayer.controls.play')))
const hasChapters = computed(() => player.chapters.value.length > 0)
const canGoBack = computed(() => player.position.value > 0.5)
const canGoForward = computed(() =>
  hasChapters.value ? player.chapterIndex.value < player.chapters.value.length - 1 : player.assets.value.length > 1,
)
const disabled = computed(() => player.status.value !== 'ready' || player.errorCode.value === 'unsupported')
const playBox = computed(() => ({ lg: 'size-16', md: 'size-12', sm: 'size-10' })[props.size])
const playGlyph = computed(() => ({ lg: 'size-6', md: 'size-5', sm: 'size-4' })[props.size])
const chapterBox = computed(() => ({ lg: 'size-11', md: 'size-9', sm: 'size-[34px]' })[props.size])
const chapterGlyph = computed(() => ({ lg: 'size-[22px]', md: 'size-5', sm: 'size-[18px]' })[props.size])
const gap = computed(() => ({ lg: 'gap-2 sm:gap-4', md: 'gap-1.5', sm: 'gap-1' })[props.size])
const previousLabel = computed(() => (hasChapters.value ? t('audioPlayer.controls.previousChapter') : t('audioPlayer.controls.previousTrack')))
const nextLabel = computed(() => (hasChapters.value ? t('audioPlayer.controls.nextChapter') : t('audioPlayer.controls.nextTrack')))

function handleToggle() {
  player.toggle()
}
function handleSkipBack() {
  player.skipBack()
}
function handleSkipForward() {
  player.skipForward()
}
function handlePrevious() {
  player.previousChapter()
}
function handleNext() {
  player.nextChapter()
}
</script>

<template>
  <div class="flex items-center justify-center" :class="gap">
    <button
      v-if="chapterButtons"
      type="button"
      :aria-label="previousLabel"
      :title="previousLabel"
      :disabled="disabled || !canGoBack"
      class="inline-flex shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
      :class="chapterBox"
      @click="handlePrevious"
    >
      <SkipBack :class="chapterGlyph" aria-hidden="true" />
    </button>
    <SkipButton direction="back" :seconds="player.skipBackSeconds.value" :size="size" @press="handleSkipBack" />
    <button
      type="button"
      :aria-label="playLabel"
      :title="playLabel"
      :disabled="disabled"
      class="inline-flex shrink-0 items-center justify-center rounded-full bg-foreground text-background shadow-lg transition-transform hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 motion-reduce:transition-none motion-reduce:hover:scale-100"
      :class="playBox"
      @click="handleToggle"
    >
      <LoaderCircle v-if="showSpinner" :class="playGlyph" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
      <Pause v-else-if="player.isPlaying.value" :class="playGlyph" class="fill-current" aria-hidden="true" />
      <Play v-else :class="playGlyph" class="ms-0.5 fill-current" aria-hidden="true" />
    </button>
    <SkipButton direction="forward" :seconds="player.skipForwardSeconds.value" :size="size" @press="handleSkipForward" />
    <button
      v-if="chapterButtons"
      type="button"
      :aria-label="nextLabel"
      :title="nextLabel"
      :disabled="disabled || !canGoForward"
      class="inline-flex shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
      :class="chapterBox"
      @click="handleNext"
    >
      <SkipForward :class="chapterGlyph" aria-hidden="true" />
    </button>
  </div>
</template>
