<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { usePlayerFormat } from '../composables/usePlayerFormat'
import { chapterIndexAt, formatClock } from '../lib/timeline'
import PlayerRange from './PlayerRange.vue'

const props = withDefaults(defineProps<{ labels?: boolean; short?: boolean }>(), { labels: true, short: false })
const { t } = useI18n()
const format = usePlayerFormat()
const player = useAudiobookPlayer()
const preview = ref<number | null>(null)

const shown = computed(() => preview.value ?? player.position.value)
const total = computed(() => player.totalSeconds.value)
const ticks = computed(() => {
  if (total.value <= 0 || player.chapters.value.length > 120) return []
  return player.chapters.value.slice(1).map((chapter) => chapter.start / total.value)
})
const label = computed(() => t('audioPlayer.progress.bookPosition'))
const valueText = computed(() => t('audioPlayer.progress.of', { position: formatClock(shown.value), total: formatClock(total.value) }))
const where = computed(() =>
  t('audioPlayer.progress.bookWhere', {
    position: formatClock(shown.value),
    total: formatClock(total.value),
    percent: format.percent(total.value > 0 ? shown.value / total.value : 0),
  }),
)
const left = computed(() => {
  const leftText = format.length(player.bookLeftWall.value)
  const finish = player.forecast.value
  if (props.short || !finish) return t('audioPlayer.progress.left', { time: leftText })
  return t('audioPlayer.progress.leftWithFinish', { time: leftText, date: format.day(finish) })
})

function hoverText(value: number): string {
  const index = chapterIndexAt(player.chapters.value, value)
  const chapter = index >= 0 ? player.chapters.value[index] : null
  return chapter ? t('audioPlayer.progress.hoverChapter', { time: formatClock(value), chapter: chapter.title }) : formatClock(value)
}
function handlePreview(value: number | null) {
  preview.value = value
}
function handleCommit(value: number) {
  player.seekTo(value, { undoable: true })
}
</script>

<template>
  <div class="min-w-0">
    <PlayerRange
      :value="player.position.value"
      :max="Math.max(1, total)"
      :label="label"
      :value-text="valueText"
      :ticks="ticks"
      :hover-text="hoverText"
      thin
      accent
      @preview="handlePreview"
      @commit="handleCommit"
    />
    <div v-if="labels" class="mt-1 flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
      <span class="truncate">{{ where }}</span>
      <span class="truncate text-end">{{ left }}</span>
    </div>
  </div>
</template>
