<script setup lang="ts">
import { watch } from 'vue'
import { useRoute } from 'vue-router'
import { useChangePasswordDialog } from '@/composables/useChangePasswordDialog'
import ChangePasswordDialog from '@/features/auth/ChangePasswordDialog.vue'
import WhatsNewDialog from '@/features/whats-new/WhatsNewDialog.vue'
import { useWhatsNew } from '@/features/whats-new/composables/useWhatsNew'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useSessionBootstrap } from '@/features/auth/composables/useSessionBootstrap'
import ServerReconnectScreen from '@/features/auth/components/ServerReconnectScreen.vue'
import TtsMiniPlayer from '@/features/tts/components/TtsMiniPlayer.vue'
import MediaOverlayMiniPlayer from '@/features/reader/media-overlay/components/MediaOverlayMiniPlayer.vue'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resolveRouteViewKey } from '@/router/view-key'
import LegalNotices from '@/components/legal/LegalNotices.vue'
import StoryGuideBuildDialog from '@/features/story-guide/components/StoryGuideBuildDialog.vue'
import { useStoryGuideBuildRequest } from '@/features/story-guide/composables/useStoryGuideBuildRequest'

const TOASTER_BOTTOM = 'max(16px, var(--tts-mini-player-clearance, 0px), var(--chapter-save-bar-clearance, 0px))'
const TOASTER_OFFSET = { right: '16px', bottom: TOASTER_BOTTOM }
const TOASTER_MOBILE_OFFSET = { ...TOASTER_OFFSET, left: '16px' }

const { isOpen } = useChangePasswordDialog()
const { request: storyGuideBuildRequest, closeStoryGuideBuild } = useStoryGuideBuildRequest()

const route = useRoute()
const { user } = useAuth()
const { unreachable: serverUnreachable } = useSessionBootstrap()
const { popupOpen, evaluate, syncPopup } = useWhatsNew()

watch(
  () => user.value,
  async (current) => {
    if (!current) return
    await evaluate()
    syncPopup(route.name as string | undefined)
  },
  { immediate: true },
)

watch(
  () => route.name,
  (name) => syncPopup(name as string | undefined),
)
</script>

<template>
  <TooltipProvider :delay-duration="0">
    <ServerReconnectScreen v-if="serverUnreachable" />
    <router-view v-slot="{ Component, route: activeRoute }">
      <Transition name="page" mode="out-in">
        <component :is="Component" :key="resolveRouteViewKey(activeRoute)" />
      </Transition>
    </router-view>
    <ChangePasswordDialog v-if="isOpen" />
    <WhatsNewDialog v-if="popupOpen" />
    <StoryGuideBuildDialog
      v-if="storyGuideBuildRequest"
      :key="storyGuideBuildRequest.bookId"
      :request="storyGuideBuildRequest"
      @close="closeStoryGuideBuild"
    />
    <LegalNotices />
    <TtsMiniPlayer />
    <MediaOverlayMiniPlayer />
    <Toaster rich-colors position="bottom-right" :visible-toasts="5" :gap="8" :offset="TOASTER_OFFSET" :mobile-offset="TOASTER_MOBILE_OFFSET" />
  </TooltipProvider>
</template>
