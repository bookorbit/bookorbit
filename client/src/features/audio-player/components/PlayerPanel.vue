<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Keyboard } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { useAudiobookUpNext } from '../composables/useAudiobookUpNext'
import BookmarkList from './BookmarkList.vue'
import ChapterList from './ChapterList.vue'
import UpNextList from './UpNextList.vue'
import type { PlayerPanelTab } from '../lib/player-options'

const props = withDefaults(defineProps<{ tab?: PlayerPanelTab; shortcutsHint?: boolean }>(), { tab: 'chapters', shortcutsHint: false })
const emit = defineEmits<{ 'update:tab': [tab: PlayerPanelTab]; showShortcuts: [] }>()
const { t } = useI18n()
const player = useAudiobookPlayer()
const upNext = useAudiobookUpNext()
const current = ref<PlayerPanelTab>(props.tab)
const tabButtons = ref<HTMLButtonElement[]>([])

watch(
  () => props.tab,
  (tab) => {
    current.value = tab
  },
)

const upNextCount = computed(() => upNext.items.value.filter((item) => item.bookId !== player.session.value?.bookId).length)
const tabs = computed(() => [
  { id: 'chapters' as const, label: t('audioPlayer.panel.chapters'), count: player.chapters.value.length },
  { id: 'bookmarks' as const, label: t('audioPlayer.panel.bookmarks'), count: player.bookmarks.value.length },
  { id: 'upNext' as const, label: t('audioPlayer.panel.upNext'), count: upNextCount.value },
])

function select(tab: PlayerPanelTab) {
  current.value = tab
  emit('update:tab', tab)
}
function handleSelect(tab: PlayerPanelTab) {
  select(tab)
}
function handleTabKeydown(event: KeyboardEvent) {
  const order = tabs.value.map((tab) => tab.id)
  const index = order.indexOf(current.value)
  const rtl = getComputedStyle(event.currentTarget as Element).direction === 'rtl'
  let next = index
  if (event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')) next = (index + 1) % order.length
  else if (event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')) next = (index - 1 + order.length) % order.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = order.length - 1
  else return
  event.preventDefault()
  select(order[next]!)
  tabButtons.value[next]?.focus()
}
function handleShortcuts() {
  emit('showShortcuts')
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-3">
    <div
      role="tablist"
      :aria-label="t('audioPlayer.panel.label')"
      class="flex shrink-0 gap-1 rounded-[10px] bg-foreground/[0.06] p-1"
      @keydown="handleTabKeydown"
    >
      <button
        v-for="tab in tabs"
        :id="`audio-player-tab-${tab.id}`"
        ref="tabButtons"
        :key="tab.id"
        type="button"
        role="tab"
        :aria-selected="current === tab.id"
        :aria-controls="`audio-player-panel-${tab.id}`"
        :tabindex="current === tab.id ? 0 : -1"
        class="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[7px] text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="current === tab.id ? 'bg-muted text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'"
        @click="handleSelect(tab.id)"
      >
        {{ tab.label }}
        <span v-if="tab.count" class="text-xs font-medium text-muted-foreground tabular-nums">{{ formatNumber(tab.count) }}</span>
      </button>
    </div>
    <div :id="`audio-player-panel-${current}`" role="tabpanel" :aria-labelledby="`audio-player-tab-${current}`" class="flex min-h-0 flex-1 flex-col">
      <ChapterList v-if="current === 'chapters'" />
      <BookmarkList v-else-if="current === 'bookmarks'" />
      <UpNextList v-else />
    </div>
    <button
      v-if="shortcutsHint"
      type="button"
      class="flex h-11 shrink-0 items-center gap-2 border-t border-border/60 text-start text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="handleShortcuts"
    >
      <Keyboard class="size-4 shrink-0" aria-hidden="true" />
      {{ t('audioPlayer.shortcuts.hint') }}
    </button>
  </div>
</template>
