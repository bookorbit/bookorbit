<script setup lang="ts">
import { computed } from 'vue'
import { Check, Clock3, Copy, ExternalLink, KeyRound, Link, Loader2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { StoryGuideCounts } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import { useStoryGuidePublish } from '../../composables/useStoryGuidePublish'
import { storyGuideFactsText } from '../../lib/story-guide-import-view'
import StoryGuideDialog from './StoryGuideDialog.vue'

/**
 * Publishes a guide on the Guide Hub: what leaves the server, then the steps in turn. Connect GitHub
 * once, publish, wait for review when the hub asks for it, copy the link. It lives only while it is
 * open, so closing it ends a request that is on its way; what was published is remembered by the
 * browser and read again the next time.
 */
const props = defineProps<{
  open: boolean
  bookId: number
  fileId: number | null
  builtAt: string
  bookTitle: string
  counts: StoryGuideCounts | null
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const {
  frame,
  frameAddress,
  challenge,
  connection,
  publication,
  pair,
  working,
  connecting,
  copied,
  problem,
  retryTime,
  connectLink,
  guideLink,
  handlePublish,
  handleConnect,
  handleCopy,
} = useStoryGuidePublish(props)

const holds = computed(() => (props.counts ? storyGuideFactsText(props.counts, ['people', 'places', 'terms', 'ties', 'summaries']) : ''))
const held = computed(() => publication.value?.state === 'held')
/** Nothing waits on GitHub, on a review or on a copied link yet: the dialog is at its first step. */
const publishing = computed(() => !pair.value && !held.value && !guideLink.value)
const problemText = computed(() => {
  if (!problem.value) return ''
  if (problem.value === 'rateLimited' && retryTime.value) return t('book.detail.storyGuide.publish.rateLimitedUntil', { time: retryTime.value })
  return t(`book.detail.storyGuide.publish.${problem.value}`)
})
const primaryLabel = computed(() => {
  if (guideLink.value) return t('book.detail.storyGuide.publish.copy')
  if (connection.value) return t(working.value ? 'book.detail.storyGuide.publish.working' : 'book.detail.storyGuide.publish.action')
  return t(working.value ? 'book.detail.storyGuide.publish.preparingConnection' : 'book.detail.storyGuide.publish.connect')
})

function handleClose() {
  emit('close')
}

function handlePrimary() {
  if (guideLink.value) void handleCopy()
  else void handlePublish()
}
</script>

<template>
  <StoryGuideDialog
    :open="open"
    :title="t('book.detail.storyGuide.publishDialog.title')"
    :description="bookTitle"
    width="small"
    :holds="working || connecting"
    :return-focus="returnFocus"
    @close="handleClose"
  >
    <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-3.5 sm:px-[18px]" data-testid="story-guide-publish-dialog">
      <ul v-if="!guideLink" class="rounded-[10px] border border-border" data-testid="story-guide-publish-facts">
        <li v-if="holds" class="flex gap-2.5 border-b border-border px-3 py-2">
          <Check class="mt-px size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <span class="min-w-0">{{ holds }}</span>
        </li>
        <li class="flex gap-2.5 border-b border-border px-3 py-2">
          <Check class="mt-px size-[17px] shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          <span class="min-w-0">{{ t('book.detail.storyGuide.export.about') }}</span>
        </li>
        <li class="flex gap-2.5 px-3 py-2">
          <X class="mt-px size-[17px] shrink-0 text-muted-foreground" aria-hidden="true" />
          <span class="min-w-0">{{ t('book.detail.storyGuide.export.without') }}</span>
        </li>
      </ul>

      <div v-if="pair" class="rounded-[10px] border border-border px-3 py-2.5" data-testid="story-guide-hub-setup">
        <p class="leading-snug">{{ t('book.detail.storyGuide.publish.about') }}</p>
        <p class="mt-1.5 text-[12.5px] text-muted-foreground tabular-nums">
          {{ t('book.detail.storyGuide.publish.code', { code: pair.id.slice(0, 6) }) }}
        </p>
        <p v-if="connecting" role="status" class="mt-1.5 flex items-center gap-2 text-[12.5px] text-muted-foreground">
          <Loader2 class="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('book.detail.storyGuide.publish.connecting') }}
        </p>
      </div>

      <div v-else-if="held" class="rounded-[10px] border border-border px-3 py-2.5">
        <p role="status" class="flex items-center gap-1.5 font-medium">
          <Clock3 class="size-[15px] shrink-0 text-primary" aria-hidden="true" />
          {{ t('book.detail.storyGuide.publish.held') }}
        </p>
        <p class="mt-1 text-[12.5px] leading-snug text-muted-foreground">{{ t('book.detail.storyGuide.publish.heldHint') }}</p>
      </div>

      <div v-else-if="guideLink" class="rounded-[10px] border border-border px-3 py-2.5">
        <p :class="copied ? 'flex items-center gap-1.5 font-medium text-[var(--pill-success)]' : 'font-medium'" role="status">
          <template v-if="copied">
            <Check class="size-[15px] shrink-0" aria-hidden="true" />
            {{ t('book.detail.storyGuide.publish.copied') }}
          </template>
          <template v-else>{{ t('book.detail.storyGuide.publish.link') }}</template>
        </p>
        <input
          class="mt-2 h-9 w-full min-w-0 rounded-md border border-input bg-background px-2.5 font-mono text-[12.5px]"
          :aria-label="t('book.detail.storyGuide.publish.link')"
          :value="guideLink"
          readonly
        />
      </div>

      <template v-if="publishing">
        <p v-if="connection" class="flex items-center gap-2">
          <Check class="size-4 shrink-0 text-[var(--pill-success)]" aria-hidden="true" />
          {{ t('book.detail.storyGuide.publish.publishesPublicAs', { login: `@${connection.login}` }) }}
        </p>
        <p v-else>{{ t('book.detail.storyGuide.publishDialog.hint') }}</p>
      </template>
      <p v-else-if="guideLink" class="text-[12.5px] leading-[17px] text-muted-foreground">
        {{ t('book.detail.storyGuide.publishDialog.credit', { login: connection ? `@${connection.login}` : '' }) }}
      </p>
      <p v-if="!guideLink" class="text-[12.5px] leading-[17px] text-muted-foreground">{{ t('book.detail.storyGuide.publishDialog.public') }}</p>

      <p
        v-if="problemText"
        role="alert"
        class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2"
        data-testid="story-guide-publish-problem"
      >
        {{ problemText }}
      </p>

      <iframe
        v-if="frameAddress"
        ref="frame"
        :src="frameAddress"
        :title="t('book.detail.storyGuide.publish.challenge')"
        class="border-0"
        :class="challenge ? 'h-[140px] w-[150px] max-w-full self-start' : 'absolute size-0'"
        :tabindex="challenge ? 0 : -1"
        :aria-hidden="!challenge"
        referrerpolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms"
      />
    </div>

    <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
      <p class="min-w-0 flex-[1_1_140px] text-[12.5px] text-muted-foreground">{{ t('book.detail.storyGuide.publishDialog.where') }}</p>
      <div class="flex w-full gap-2 sm:w-auto">
        <Button type="button" variant="outline" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" @click="handleClose">
          {{ t(guideLink || held ? 'common.close' : 'common.cancel') }}
        </Button>
        <Button v-if="pair" class="h-[42px] flex-1 sm:h-[34px] sm:flex-none" as-child>
          <a :href="connectLink" target="_blank" rel="noopener noreferrer" @click="handleConnect">
            <ExternalLink aria-hidden="true" />
            {{ t('book.detail.storyGuide.publish.continueToGitHub') }}
          </a>
        </Button>
        <Button
          v-else-if="!held"
          type="button"
          class="h-[42px] flex-1 sm:h-[34px] sm:flex-none"
          :variant="guideLink ? 'outline' : 'default'"
          :disabled="working"
          data-testid="story-guide-publish-primary"
          @click="handlePrimary"
        >
          <Loader2 v-if="working" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
          <Copy v-else-if="guideLink" aria-hidden="true" />
          <Link v-else-if="connection" aria-hidden="true" />
          <KeyRound v-else aria-hidden="true" />
          {{ primaryLabel }}
        </Button>
      </div>
    </footer>
  </StoryGuideDialog>
</template>
