<script setup lang="ts">
import { computed } from 'vue'
import { EyeOff, Galaxy, ScrollText, Waypoints, X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { useI18n } from 'vue-i18n'
import type { StoryGuideCounts } from '@bookorbit/types'

import appStoreBadge from '@/assets/app-store-badge.svg'
import googlePlayBadge from '@/assets/google-play-badge.png'
import entryArt from '@/assets/story-guide/story-guide-entry.svg'
import skyArt from '@/assets/story-guide/story-guide-sky.svg'
import { Button } from '@/components/ui/button'
import { ANDROID_PLAY_STORE_URL, IOS_APP_STORE_URL } from '@/lib/app-links'
import { STORY_GUIDE_COUNT_ICONS } from '../lib/story-guide-count-icons'
import { storyGuideCountItems } from '../lib/story-guide-counts'

/**
 * What the guide does in the apps, and why the web lists no names. The web shows numbers and nothing
 * else of a guide, so this is where a person learns what the numbers are for.
 */
const props = defineProps<{
  open: boolean
  /** The book, how much of it the guide covers and when it was built. */
  description: string
  counts: StoryGuideCounts | null
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

const FEATURES = [
  { key: 'constellations', icon: Galaxy },
  { key: 'sky', icon: Waypoints },
  { key: 'recap', icon: ScrollText },
  { key: 'spoilers', icon: EyeOff },
] as const

const keyItems = computed(() => storyGuideCountItems(props.counts))

function handleClose() {
  emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) handleClose()
}

function handleCloseAutoFocus(event: Event) {
  const target = props.returnFocus?.()
  if (!target?.isConnected) return
  event.preventDefault()
  target.focus()
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[92svh] flex-col overflow-hidden rounded-t-[18px] border border-border bg-card text-[13px] leading-[18px] text-foreground shadow-xl focus-visible:outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[calc(100svh-4rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:max-w-[780px]"
        aria-modal="true"
        data-testid="story-guide-dialog"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <header class="flex flex-none items-start gap-3 px-4 pt-3.5 pb-3 sm:px-[18px]">
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-base leading-[22px] font-bold">{{ t('book.detail.storyGuide.howItWorks.title') }}</DialogTitle>
            <DialogDescription class="mt-0.5 line-clamp-2 text-[12.5px] break-words text-muted-foreground" :title="description">{{
              description
            }}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" class="-me-1 shrink-0" :aria-label="t('common.close')" @click="handleClose">
            <X class="size-[17px]" aria-hidden="true" />
          </Button>
        </header>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3.5 sm:px-[18px]">
          <div class="grid gap-5 sm:grid-cols-[minmax(0,1fr)_296px] sm:items-center sm:gap-[26px]">
            <div>
              <p class="text-[14.5px] leading-[1.4] font-[650] text-balance">{{ t('book.detail.storyGuide.howItWorks.lead') }}</p>
              <p class="mt-1.5 text-[13px] leading-normal text-muted-foreground">{{ t('book.detail.storyGuide.howItWorks.intro') }}</p>

              <ul
                v-if="keyItems.length > 0"
                class="mt-3.5 grid grid-cols-[repeat(auto-fit,minmax(76px,1fr))] gap-2"
                :aria-label="t('book.detail.storyGuide.counts.label')"
                data-testid="story-guide-how-key"
              >
                <li v-for="item in keyItems" :key="item.kind" class="grid gap-px rounded-[9px] border border-border px-2.5 py-1.5">
                  <span class="inline-flex items-center gap-1.5 text-[13px] font-semibold tabular-nums">
                    <component :is="STORY_GUIDE_COUNT_ICONS[item.kind]" class="size-[15px] shrink-0 text-muted-foreground" aria-hidden="true" />
                    {{ item.value }}
                  </span>
                  <span class="text-[11.5px] text-muted-foreground">{{ item.label }}</span>
                </li>
              </ul>

              <ul class="mt-4 grid gap-3.5">
                <li v-for="feature in FEATURES" :key="feature.key" class="grid grid-cols-[30px_minmax(0,1fr)] gap-[11px]">
                  <span
                    class="grid size-[30px] place-items-center rounded-[9px] bg-primary/14 text-primary ring-1 ring-inset ring-primary/30"
                    aria-hidden="true"
                  >
                    <component :is="feature.icon" class="size-4" />
                  </span>
                  <span>
                    <b class="block text-[13px] font-[650]">{{ t(`book.detail.storyGuide.howItWorks.${feature.key}.title`) }}</b>
                    <span class="mt-px block text-[12.5px] leading-[1.45] text-muted-foreground">{{
                      t(`book.detail.storyGuide.howItWorks.${feature.key}.body`)
                    }}</span>
                  </span>
                </li>
              </ul>
            </div>

            <div
              class="relative order-first h-[168px] overflow-hidden [mask-image:linear-gradient(#000_62%,transparent)] sm:order-none sm:h-[358px] sm:[mask-image:none]"
              aria-hidden="true"
            >
              <img :src="skyArt" alt="" width="158" height="322" class="absolute end-2 top-2 w-[158px] sm:end-0 sm:top-0" />
              <img :src="entryArt" alt="" width="158" height="322" class="absolute start-2 top-[30px] z-10 w-[158px] sm:start-0 sm:top-9" />
            </div>
          </div>
        </div>

        <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
          <p class="min-w-0 flex-[1_1_160px] text-[12.5px] text-muted-foreground">{{ t('book.detail.storyGuide.howItWorks.mobilePlatforms') }}</p>
          <div class="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button type="button" variant="outline" class="h-10 flex-1 sm:flex-none" @click="handleClose">{{ t('common.close') }}</Button>
            <div class="flex flex-wrap items-center gap-2">
              <a
                :href="IOS_APP_STORE_URL"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-block h-10 shrink-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                data-testid="story-guide-app-store"
              >
                <img :src="appStoreBadge" :alt="t('book.detail.storyGuide.howItWorks.appStore')" class="h-10 w-auto" />
              </a>
              <a
                :href="ANDROID_PLAY_STORE_URL"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-block h-10 shrink-0 rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <img :src="googlePlayBadge" :alt="t('common.appStores.googlePlay')" class="h-10 w-auto" />
              </a>
            </div>
          </div>
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
