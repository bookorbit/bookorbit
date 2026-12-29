<script setup lang="ts">
import { computed } from 'vue'
import { Headphones } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'

withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })
const { t } = useI18n()
const player = useAudiobookPlayer()

const state = computed(() => player.endOfBook.value)
const next = computed(() => state.value?.next ?? null)
const heading = computed(() => {
  if (!next.value) return t('audioPlayer.end.finished')
  if (state.value?.countdown !== null && state.value?.countdown !== undefined)
    return t('audioPlayer.end.countdown', { seconds: state.value.countdown })
  return next.value.fromQueue ? t('audioPlayer.end.upNext') : t('audioPlayer.end.nextInSeries')
})

function handlePlay() {
  void player.playNext()
}
function handleCancel() {
  player.cancelCountdown()
}
</script>

<template>
  <div v-if="state" role="region" :aria-label="t('audioPlayer.end.label')">
    <div class="flex items-center gap-3 rounded-lg border border-border bg-card/95 p-3 shadow-lg">
      <img v-if="next?.thumbUrl" :src="next.thumbUrl" alt="" class="size-12 shrink-0 rounded-md object-cover" />
      <span v-else class="flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden="true">
        <Headphones class="size-5" />
      </span>
      <div class="min-w-0 flex-1" aria-live="polite">
        <p class="text-xs font-medium text-muted-foreground tabular-nums">{{ heading }}</p>
        <p v-if="next" class="text-sm font-semibold break-words text-foreground">{{ next.title }}</p>
        <p v-else class="text-sm text-foreground">{{ t('audioPlayer.end.nothingNext') }}</p>
      </div>
      <div v-if="next" class="flex shrink-0 gap-2">
        <Button v-if="state.countdown !== null" size="sm" variant="ghost" @click="handleCancel">{{ t('common.cancel') }}</Button>
        <Button size="sm" @click="handlePlay">{{ t('audioPlayer.end.playNow') }}</Button>
      </div>
    </div>
  </div>
</template>
