<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { AudioLines, Check, Search } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { usePlayerFormat } from '../composables/usePlayerFormat'
import { formatClock } from '../lib/timeline'

const { t } = useI18n()
const format = usePlayerFormat()
const player = useAudiobookPlayer()
const query = ref('')
const list = ref<HTMLElement | null>(null)

const rows = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  const all = player.chapters.value
  return needle ? all.filter((chapter) => chapter.title.toLocaleLowerCase().includes(needle)) : all
})
const summary = computed(() => {
  const count = player.chapters.value.length
  const length = format.length(player.totalSeconds.value)
  const finish = player.forecast.value
  return finish
    ? t('audioPlayer.chapters.summaryWithFinish', { count, length, date: format.day(finish) })
    : t('audioPlayer.chapters.summary', { count, length })
})
const chapterFill = computed(() => (player.chapterLength.value > 0 ? (player.chapterElapsed.value / player.chapterLength.value) * 100 : 0))

function lengthOf(index: number): number {
  const chapter = player.chapters.value[index]
  if (!chapter) return 0
  const next = player.chapters.value[index + 1]
  return Math.max(0, (next ? next.start : player.totalSeconds.value) - chapter.start)
}

function handlePlay(index: number) {
  player.playChapter(index)
}

async function scrollToCurrent() {
  await nextTick()
  const container = list.value
  const row = container?.querySelector<HTMLElement>('[data-current="true"]')
  // Scrolls the list alone: scrollIntoView would also move the player around it.
  if (container && row) container.scrollTop = row.offsetTop - container.clientHeight / 2 + row.offsetHeight / 2
}

onMounted(scrollToCurrent)
// A book that finishes loading after the list appears still opens the list at its chapter.
watch(
  () => (player.status.value === 'ready' ? player.session.value?.bookId : null),
  (bookId) => {
    if (bookId) void scrollToCurrent()
  },
)
defineExpose({ scrollToCurrent })
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <label
      class="flex h-[38px] shrink-0 items-center gap-2 rounded-md border border-border bg-foreground/5 px-3 text-muted-foreground focus-within:ring-2 focus-within:ring-ring"
    >
      <Search class="size-4 shrink-0" aria-hidden="true" />
      <input
        v-model="query"
        type="search"
        :aria-label="t('audioPlayer.chapters.search')"
        :placeholder="t('audioPlayer.chapters.search')"
        class="min-w-0 flex-1 border-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
    <p class="shrink-0 px-1 text-xs text-muted-foreground">{{ summary }}</p>
    <div ref="list" class="relative -mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-2">
      <p v-if="rows.length === 0" class="px-2 py-6 text-center text-sm text-muted-foreground">
        {{ player.chapters.value.length === 0 ? t('audioPlayer.chapters.none') : t('audioPlayer.chapters.noMatch') }}
      </p>
      <ul v-else class="flex flex-col gap-0.5">
        <li v-for="chapter in rows" :key="chapter.id">
          <button
            type="button"
            :data-current="chapter.index === player.chapterIndex.value"
            :aria-current="chapter.index === player.chapterIndex.value ? 'true' : undefined"
            class="flex min-h-[52px] w-full items-center gap-3 rounded-lg px-3.5 py-2 text-start transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="chapter.index === player.chapterIndex.value ? 'bg-foreground/[0.07]' : ''"
            @click="handlePlay(chapter.index)"
          >
            <span class="flex w-[18px] shrink-0 justify-center">
              <AudioLines v-if="chapter.index === player.chapterIndex.value" class="size-4 text-primary" aria-hidden="true" />
              <Check
                v-else-if="chapter.index < player.chapterIndex.value"
                class="size-4 text-muted-foreground"
                :aria-label="t('audioPlayer.chapters.played')"
              />
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-1">
              <span
                class="text-sm break-words"
                :class="chapter.index === player.chapterIndex.value ? 'font-semibold text-primary' : 'text-foreground'"
                >{{ chapter.title }}</span
              >
              <span v-if="chapter.index === player.chapterIndex.value" class="block h-[3px] rounded-full bg-foreground/20" aria-hidden="true">
                <span class="block h-[3px] rounded-full bg-primary" :style="{ width: `${chapterFill}%` }" />
              </span>
              <span v-else class="text-xs text-muted-foreground tabular-nums">{{
                t('audioPlayer.chapters.starts', { time: formatClock(chapter.start) })
              }}</span>
            </span>
            <span class="shrink-0 text-xs text-muted-foreground tabular-nums">
              {{
                chapter.index === player.chapterIndex.value
                  ? t('audioPlayer.progress.left', { time: formatClock(player.chapterLeftWall.value) })
                  : formatClock(lengthOf(chapter.index))
              }}
            </span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>
