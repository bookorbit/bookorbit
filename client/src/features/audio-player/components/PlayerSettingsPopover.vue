<script setup lang="ts">
import { computed, ref } from 'vue'
import { Bookmark, BookOpen, Ellipsis, Keyboard, Power, Settings, SlidersHorizontal } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatNumber } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { SKIP_CHOICES } from '../lib/player-options'

const props = withDefaults(defineProps<{ variant?: 'icon' | 'tile' }>(), { variant: 'icon' })
const emit = defineEmits<{ showBookmarks: []; showShortcuts: []; openBook: []; openSettings: []; close: [] }>()
const { t } = useI18n()
const player = useAudiobookPlayer()
const open = ref(false)
const row =
  'flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-start text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none'

const label = computed(() => (props.variant === 'tile' ? t('audioPlayer.settings.more') : t('audioPlayer.settings.title')))

function secondsLabel(seconds: number): string {
  return t('audioPlayer.settings.seconds', { seconds: formatNumber(seconds) })
}
function handleOpenChange(value: boolean) {
  open.value = value
}
function handleSkipBack(event: Event) {
  player.setSkip('back', Number((event.target as HTMLSelectElement).value))
}
function handleSkipForward(event: Event) {
  player.setSkip('forward', Number((event.target as HTMLSelectElement).value))
}
function run(action: 'showBookmarks' | 'showShortcuts' | 'openBook' | 'openSettings' | 'close') {
  open.value = false
  if (action === 'showBookmarks') emit('showBookmarks')
  else if (action === 'showShortcuts') emit('showShortcuts')
  else if (action === 'openBook') emit('openBook')
  else if (action === 'openSettings') emit('openSettings')
  else emit('close')
}
function handleBookmarks() {
  run('showBookmarks')
}
function handleShortcuts() {
  run('showShortcuts')
}
function handleBook() {
  run('openBook')
}
function handleSettings() {
  run('openSettings')
}
function handleClose() {
  run('close')
}
</script>

<template>
  <Popover :open="open" @update:open="handleOpenChange">
    <PopoverTrigger as-child>
      <button
        v-if="variant === 'icon'"
        type="button"
        :aria-label="label"
        :title="label"
        class="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Settings class="size-5" aria-hidden="true" />
      </button>
      <button
        v-else
        type="button"
        :aria-label="label"
        class="inline-flex h-14 min-w-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Ellipsis class="size-5" aria-hidden="true" />
        <span class="text-[11px] font-medium text-muted-foreground">{{ label }}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent class="w-72 p-2" :side="variant === 'tile' ? 'top' : 'bottom'" align="end" :side-offset="8">
      <div class="grid grid-cols-2 gap-2 p-2">
        <label class="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          {{ t('audioPlayer.settings.skipBack') }}
          <select
            :value="player.skipBackSeconds.value"
            class="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @change="handleSkipBack"
          >
            <option v-for="seconds in SKIP_CHOICES" :key="seconds" :value="seconds">{{ secondsLabel(seconds) }}</option>
          </select>
        </label>
        <label class="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          {{ t('audioPlayer.settings.skipForward') }}
          <select
            :value="player.skipForwardSeconds.value"
            class="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            @change="handleSkipForward"
          >
            <option v-for="seconds in SKIP_CHOICES" :key="seconds" :value="seconds">{{ secondsLabel(seconds) }}</option>
          </select>
        </label>
      </div>
      <div class="my-1 h-px bg-border" />
      <button v-if="variant === 'tile'" type="button" :class="[row, 'text-foreground']" @click="handleBookmarks">
        <Bookmark class="size-4" aria-hidden="true" />
        {{ t('audioPlayer.panel.bookmarks') }}
      </button>
      <button v-else type="button" :class="[row, 'text-foreground']" @click="handleShortcuts">
        <Keyboard class="size-4" aria-hidden="true" />
        {{ t('audioPlayer.shortcuts.title') }}
      </button>
      <button type="button" :class="[row, 'text-foreground']" @click="handleBook">
        <BookOpen class="size-4" aria-hidden="true" />
        {{ t('audioPlayer.settings.bookDetails') }}
      </button>
      <button type="button" :class="[row, 'text-foreground']" @click="handleSettings">
        <SlidersHorizontal class="size-4" aria-hidden="true" />
        {{ t('audioPlayer.settings.allSettings') }}
      </button>
      <div class="my-1 h-px bg-border" />
      <button type="button" :class="[row, 'text-destructive']" @click="handleClose">
        <Power class="size-4" aria-hidden="true" />
        {{ t('audioPlayer.settings.closePlayer') }}
      </button>
    </PopoverContent>
  </Popover>
</template>
