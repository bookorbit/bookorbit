<script setup lang="ts">
import { computed, ref } from 'vue'
import { Moon } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { SLEEP_CHAPTER_CHOICES, SLEEP_CUSTOM_MAX_MINUTES, SLEEP_EXTEND_MINUTES, SLEEP_MINUTE_CHOICES } from '../lib/player-options'
import { formatClock } from '../lib/timeline'

withDefaults(defineProps<{ variant?: 'pill' | 'icon' | 'tile' }>(), { variant: 'pill' })
const { t } = useI18n()
const player = useAudiobookPlayer()
const open = ref(false)
const custom = ref<number | null>(null)

const active = computed(() => player.sleep.mode !== 'off')
const left = computed(() => formatClock(player.sleepLeftWall.value))
const status = computed(() => {
  if (player.sleep.mode === 'minutes') return t('audioPlayer.sleep.stopsIn', { time: left.value })
  if (player.sleep.mode === 'chapters') return t('audioPlayer.sleep.stopsAfterChapters', { count: player.sleep.chapters, time: left.value })
  return ''
})
const short = computed(() => {
  if (player.sleep.mode === 'minutes') return left.value
  if (player.sleep.mode === 'chapters') return t('audioPlayer.sleep.shortChapters', { count: player.sleep.chapters })
  return t('audioPlayer.sleep.label')
})
const triggerLabel = computed(() => (active.value ? t('audioPlayer.sleep.triggerOn', { status: status.value }) : t('audioPlayer.sleep.triggerOff')))
const hasChapters = computed(() => player.chapters.value.length > 0)
const customValid = computed(() => custom.value !== null && custom.value >= 1 && custom.value <= SLEEP_CUSTOM_MAX_MINUTES)

function handleOpenChange(value: boolean) {
  open.value = value
}
function handleMinutes(minutes: number) {
  player.setSleepMinutes(minutes)
  open.value = false
}
function handleChapters(count: number) {
  player.setSleepChapters(count)
  open.value = false
}
function handleCustom() {
  if (!customValid.value) return
  player.setSleepMinutes(custom.value!)
  custom.value = null
  open.value = false
}
function handleExtend() {
  player.extendSleep()
}
function handleOff() {
  player.cancelSleep()
  open.value = false
}
</script>

<template>
  <Popover :open="open" @update:open="handleOpenChange">
    <PopoverTrigger as-child>
      <button
        v-if="variant === 'pill'"
        type="button"
        :aria-label="triggerLabel"
        class="inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-[13px] font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="active ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border bg-foreground/5 text-foreground hover:bg-foreground/10'"
      >
        <Moon class="size-4" aria-hidden="true" />
        {{ active ? short : t('audioPlayer.sleep.title') }}
      </button>
      <button
        v-else-if="variant === 'icon'"
        type="button"
        :aria-label="triggerLabel"
        :title="triggerLabel"
        class="inline-flex h-[34px] min-w-[34px] items-center justify-center gap-1 rounded-full px-1.5 text-xs font-semibold tabular-nums transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="active ? 'text-primary' : 'text-foreground'"
      >
        <Moon class="size-[18px]" aria-hidden="true" />
        <span v-if="player.sleep.mode === 'minutes'">{{ left }}</span>
      </button>
      <button
        v-else
        type="button"
        :aria-label="triggerLabel"
        class="inline-flex h-14 min-w-16 flex-col items-center justify-center gap-1 rounded-lg px-1 transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="active ? 'text-primary' : 'text-foreground'"
      >
        <Moon class="size-5" aria-hidden="true" />
        <span class="text-[11px] font-medium tabular-nums" :class="active ? 'text-primary' : 'text-muted-foreground'">{{ short }}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent class="w-80" side="top" :side-offset="8">
      <h3 class="text-sm font-semibold text-foreground">{{ t('audioPlayer.sleep.title') }}</h3>
      <div v-if="active" class="mt-3 rounded-md border border-primary/30 bg-primary/10 p-3">
        <p class="text-sm font-medium text-foreground tabular-nums" role="status">{{ status }}</p>
        <div class="mt-2 flex gap-2">
          <Button v-if="player.sleep.mode === 'minutes'" size="sm" variant="outline" @click="handleExtend">{{
            t('audioPlayer.sleep.extend', { minutes: SLEEP_EXTEND_MINUTES })
          }}</Button>
          <Button size="sm" variant="ghost" @click="handleOff">{{ t('audioPlayer.sleep.off') }}</Button>
        </div>
      </div>
      <p class="mt-3 text-xs font-medium text-muted-foreground">{{ t('audioPlayer.sleep.after') }}</p>
      <div class="mt-1.5 grid grid-cols-4 gap-1.5">
        <button
          v-for="minutes in SLEEP_MINUTE_CHOICES"
          :key="minutes"
          type="button"
          class="h-9 rounded-md border border-border text-sm font-medium text-foreground tabular-nums transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="handleMinutes(minutes)"
        >
          {{ t('audioPlayer.sleep.minutesShort', { minutes: formatNumber(minutes) }) }}
        </button>
      </div>
      <form class="mt-2 flex items-center gap-2" @submit.prevent="handleCustom">
        <label class="sr-only" for="audio-player-sleep-custom">{{ t('audioPlayer.sleep.customLabel') }}</label>
        <input
          id="audio-player-sleep-custom"
          v-model.number="custom"
          type="number"
          inputmode="numeric"
          min="1"
          :max="SLEEP_CUSTOM_MAX_MINUTES"
          :placeholder="t('audioPlayer.sleep.customPlaceholder')"
          class="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button type="submit" size="sm" variant="outline" :disabled="!customValid">{{ t('audioPlayer.sleep.set') }}</Button>
      </form>
      <p class="mt-3 text-xs font-medium text-muted-foreground">{{ t('audioPlayer.sleep.atEnd') }}</p>
      <div class="mt-1.5 grid grid-cols-3 gap-1.5">
        <button
          v-for="count in SLEEP_CHAPTER_CHOICES"
          :key="count"
          type="button"
          :disabled="!hasChapters"
          class="h-9 rounded-md border border-border px-1 text-xs font-medium text-foreground transition-colors hover:bg-foreground/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          @click="handleChapters(count)"
        >
          {{ t('audioPlayer.sleep.chapters', { count }) }}
        </button>
      </div>
      <p class="mt-3 text-xs text-muted-foreground">{{ t('audioPlayer.sleep.hint') }}</p>
    </PopoverContent>
  </Popover>
</template>
