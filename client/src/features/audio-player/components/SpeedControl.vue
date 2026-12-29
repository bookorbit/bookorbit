<script setup lang="ts">
import { computed } from 'vue'
import { Gauge, Minus, Plus } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { usePlayerFormat } from '../composables/usePlayerFormat'
import { SPEED_MAX, SPEED_MIN, SPEED_PRESETS, SPEED_STEP } from '../lib/player-options'
import PlayerRange from './PlayerRange.vue'

withDefaults(defineProps<{ variant?: 'pill' | 'compact' | 'tile' }>(), { variant: 'pill' })
const { t } = useI18n()
const format = usePlayerFormat()
const player = useAudiobookPlayer()

const valueText = computed(() => format.speed(player.speed.value))
const triggerLabel = computed(() => t('audioPlayer.speed.trigger', { speed: valueText.value }))

function handleCommit(value: number) {
  player.setSpeed(value)
}
function handleSlower() {
  player.setSpeed(player.speed.value - SPEED_STEP)
}
function handleFaster() {
  player.setSpeed(player.speed.value + SPEED_STEP)
}
function handlePreset(value: number) {
  player.setSpeed(value)
}
function handleUseForAll() {
  player.setSpeed(player.speed.value, 'all')
}
</script>

<template>
  <Popover>
    <PopoverTrigger as-child>
      <button
        v-if="variant === 'pill'"
        type="button"
        :aria-label="triggerLabel"
        class="inline-flex h-9 items-center gap-2 rounded-full border border-border bg-foreground/5 px-3.5 text-[13px] font-semibold text-foreground tabular-nums transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Gauge class="size-4" aria-hidden="true" />
        {{ valueText }}
      </button>
      <button
        v-else-if="variant === 'compact'"
        type="button"
        :aria-label="triggerLabel"
        :title="triggerLabel"
        class="inline-flex h-8 min-w-11 items-center justify-center rounded-md px-2 text-[13px] font-bold text-foreground tabular-nums transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {{ valueText }}
      </button>
      <button
        v-else
        type="button"
        :aria-label="triggerLabel"
        class="inline-flex h-14 min-w-16 flex-col items-center justify-center gap-1 rounded-lg px-1 text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span class="flex h-5 items-center text-[15px] font-bold tabular-nums">{{ valueText }}</span>
        <span class="text-[11px] font-medium text-muted-foreground">{{ t('audioPlayer.speed.label') }}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent class="w-80" side="top" :side-offset="8">
      <div class="flex items-baseline justify-between">
        <h3 class="text-sm font-semibold text-foreground">{{ t('audioPlayer.speed.title') }}</h3>
        <span class="text-xs text-muted-foreground">{{ t('audioPlayer.speed.thisBook') }}</span>
      </div>
      <div class="mt-3 flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon-sm"
          :aria-label="t('audioPlayer.speed.slower')"
          :disabled="player.speed.value <= SPEED_MIN"
          @click="handleSlower"
        >
          <Minus aria-hidden="true" />
        </Button>
        <output class="flex-1 text-center text-2xl font-bold text-foreground tabular-nums" aria-live="polite">{{ valueText }}</output>
        <Button
          variant="ghost"
          size="icon-sm"
          :aria-label="t('audioPlayer.speed.faster')"
          :disabled="player.speed.value >= SPEED_MAX"
          @click="handleFaster"
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <PlayerRange
        class="mt-2"
        :value="player.speed.value"
        :min="SPEED_MIN"
        :max="SPEED_MAX"
        :step="SPEED_STEP"
        :label="t('audioPlayer.speed.title')"
        :value-text="valueText"
        accent
        @commit="handleCommit"
      />
      <div class="mt-3 grid grid-cols-6 gap-1.5">
        <button
          v-for="preset in SPEED_PRESETS"
          :key="preset"
          type="button"
          class="h-8 rounded-md border text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :class="player.speed.value === preset ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground hover:bg-foreground/5'"
          :aria-pressed="player.speed.value === preset"
          @click="handlePreset(preset)"
        >
          {{ format.speed(preset) }}
        </button>
      </div>
      <Button variant="outline" size="sm" class="mt-3 w-full" @click="handleUseForAll">{{ t('audioPlayer.speed.useForAll') }}</Button>
    </PopoverContent>
  </Popover>
</template>
