<script setup lang="ts">
import { computed } from 'vue'
import { Volume1, Volume2, VolumeX } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { formatPercent } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import PlayerRange from './PlayerRange.vue'

withDefaults(defineProps<{ width?: string }>(), { width: 'w-24' })
const { t } = useI18n()
const player = useAudiobookPlayer()

const silent = computed(() => player.muted.value || player.volume.value === 0)
const muteLabel = computed(() => (silent.value ? t('audioPlayer.volume.unmute') : t('audioPlayer.volume.mute')))
const shown = computed(() => (player.muted.value ? 0 : Math.round(player.volume.value * 100)))

function handleToggleMute() {
  player.toggleMute()
}
function handleCommit(value: number) {
  player.setVolume(value / 100)
}
</script>

<template>
  <div v-if="player.volumeAdjustable" class="flex items-center gap-1.5">
    <button
      type="button"
      :aria-label="muteLabel"
      :title="muteLabel"
      :aria-pressed="silent"
      class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      @click="handleToggleMute"
    >
      <VolumeX v-if="silent" class="size-[18px]" aria-hidden="true" />
      <Volume1 v-else-if="player.volume.value < 0.5" class="size-[18px]" aria-hidden="true" />
      <Volume2 v-else class="size-[18px]" aria-hidden="true" />
    </button>
    <PlayerRange
      :class="width"
      :value="shown"
      :max="100"
      :label="t('audioPlayer.volume.label')"
      :value-text="formatPercent(shown / 100)"
      thin
      @commit="handleCommit"
    />
  </div>
</template>
