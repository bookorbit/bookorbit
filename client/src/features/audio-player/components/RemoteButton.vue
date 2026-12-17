<script setup lang="ts">
import { computed } from 'vue'
import { Airplay, Cast } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'

withDefaults(defineProps<{ size?: 'md' | 'sm' }>(), { size: 'md' })
const { t } = useI18n()
const player = useAudiobookPlayer()

const label = computed(() => {
  if (player.remote.kind === 'airplay') return t('audioPlayer.remote.airplay')
  return player.remote.connected ? t('audioPlayer.remote.casting') : t('audioPlayer.remote.cast')
})

function handleClick() {
  player.promptRemote()
}
</script>

<template>
  <button
    v-if="player.remote.kind && (player.remote.available || player.remote.connected)"
    type="button"
    :aria-label="label"
    :title="label"
    class="inline-flex shrink-0 items-center justify-center rounded-full transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :class="[size === 'md' ? 'size-10' : 'size-[34px]', player.remote.connected ? 'text-primary' : 'text-foreground']"
    @click="handleClick"
  >
    <Airplay v-if="player.remote.kind === 'airplay'" :class="size === 'md' ? 'size-5' : 'size-[18px]'" aria-hidden="true" />
    <Cast v-else :class="size === 'md' ? 'size-5' : 'size-[18px]'" aria-hidden="true" />
  </button>
</template>
