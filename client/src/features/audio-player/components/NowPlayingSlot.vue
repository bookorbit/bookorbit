<script setup lang="ts">
import { computed } from 'vue'
import TtsMiniPlayer from '@/features/tts/components/TtsMiniPlayer.vue'
import { useTtsPlayer } from '@/features/tts/composables/useTtsPlayer'
import MediaOverlayMiniPlayer from '@/features/reader/media-overlay/components/MediaOverlayMiniPlayer.vue'
import { useMediaOverlay } from '@/features/reader/media-overlay/composables/useMediaOverlay'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'
import { registerNowPlayingSlot } from '../composables/useNowPlayingSlot'
import PlayerDock from './PlayerDock.vue'

registerNowPlayingSlot()
const player = useAudiobookPlayer()
const { playbackState } = useTtsPlayer()
const mediaOverlay = useMediaOverlay()

const audiobookShown = computed(() => player.session.value !== null && player.status.value !== 'idle')
const ttsShown = computed(() => !audiobookShown.value && playbackState.value !== 'idle')
const readAlongShown = computed(() => !audiobookShown.value && !ttsShown.value && mediaOverlay.isActive.value)
const anyShown = computed(() => audiobookShown.value || ttsShown.value || readAlongShown.value)
</script>

<template>
  <div
    class="now-playing-slot shrink-0 ps-(--shell-content-gutter) pe-(--shell-gap)"
    :class="anyShown ? 'pt-(--shell-gap) pb-[env(safe-area-inset-bottom)]' : ''"
  >
    <PlayerDock />
    <TtsMiniPlayer v-if="ttsShown" docked />
    <MediaOverlayMiniPlayer v-if="readAlongShown" docked />
  </div>
</template>
