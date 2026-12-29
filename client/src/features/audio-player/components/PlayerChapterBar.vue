<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { formatClock } from '../lib/timeline'
import PlayerRange from './PlayerRange.vue'

withDefaults(defineProps<{ labels?: boolean; thick?: boolean }>(), { labels: true, thick: false })
const { t } = useI18n()
const player = useAudiobookPlayer()
const preview = ref<number | null>(null)

const elapsed = computed(() => preview.value ?? player.chapterElapsed.value)
const left = computed(() => Math.max(0, player.chapterLength.value - elapsed.value))
const scope = computed(() => player.chapter.value?.title ?? player.session.value?.title ?? '')
const label = computed(() => t('audioPlayer.progress.chapterPosition', { chapter: scope.value }))
const valueText = computed(() =>
  t('audioPlayer.progress.of', { position: formatClock(elapsed.value), total: formatClock(player.chapterLength.value) }),
)
const elapsedText = computed(() => formatClock(elapsed.value))
const leftText = computed(() => t('audioPlayer.progress.remaining', { time: formatClock(left.value) }))

function hoverText(value: number): string {
  return formatClock(value)
}
function handlePreview(value: number | null) {
  preview.value = value
}
function handleCommit(value: number) {
  player.seekTo(player.chapterStart.value + value, { undoable: true })
}
</script>

<template>
  <div class="min-w-0">
    <PlayerRange
      :value="player.chapterElapsed.value"
      :max="Math.max(1, player.chapterLength.value)"
      :label="label"
      :value-text="valueText"
      :thick="thick"
      :hover-text="hoverText"
      @preview="handlePreview"
      @commit="handleCommit"
    />
    <div v-if="labels" class="mt-1 flex justify-between text-xs text-muted-foreground tabular-nums sm:text-[13px]" aria-hidden="true">
      <span>{{ elapsedText }}</span>
      <span>{{ leftText }}</span>
    </div>
  </div>
</template>
