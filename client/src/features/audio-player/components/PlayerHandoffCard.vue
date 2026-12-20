<script setup lang="ts">
import { computed } from 'vue'
import { MonitorSmartphone } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { formatRelativeTimeFromNow } from '@/i18n/formatters'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { formatClock } from '../lib/timeline'

const { t } = useI18n()
const player = useAudiobookPlayer()

const offer = computed(() => player.handoff.value)
const where = computed(() => {
  switch (offer.value?.clientKind) {
    case 'app':
      return t('audioPlayer.handoff.inApp')
    case 'browser':
      return t('audioPlayer.handoff.inBrowser')
    default:
      return t('audioPlayer.handoff.elsewhere')
  }
})
const question = computed(() =>
  offer.value ? t('audioPlayer.handoff.question', { time: formatClock(offer.value.position), where: where.value }) : '',
)
// Another device's clock can run ahead: a time from the future reads as now.
const when = computed(() => (offer.value ? formatRelativeTimeFromNow(Math.min(Date.parse(offer.value.capturedAt), Date.now())) : ''))

function handleJump() {
  player.acceptHandoff()
}
function handleStay() {
  player.dismissHandoff()
}
</script>

<template>
  <div v-if="offer" role="region" :aria-label="t('audioPlayer.handoff.label')" aria-live="polite">
    <div class="flex flex-wrap items-center gap-3 rounded-lg border border-primary/35 bg-card/95 p-3 shadow-lg">
      <MonitorSmartphone class="size-5 shrink-0 text-primary" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium text-foreground tabular-nums">{{ question }}</p>
        <p class="text-xs text-muted-foreground">{{ when }}</p>
      </div>
      <div class="flex shrink-0 gap-2">
        <Button size="sm" variant="ghost" @click="handleStay">{{ t('audioPlayer.handoff.stay') }}</Button>
        <Button size="sm" @click="handleJump">{{ t('audioPlayer.handoff.jump') }}</Button>
      </div>
    </div>
  </div>
</template>
