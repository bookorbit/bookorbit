<script setup lang="ts">
import { Check, Clock3, Copy, KeyRound, Link, Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'
import { useStoryGuidePublish } from '../../composables/useStoryGuidePublish'

const props = defineProps<{ bookId: number; fileId: number | null; builtAt: string }>()
const { t } = useI18n()
const {
  frame,
  frameAddress,
  challenge,
  userStorage,
  connection,
  publication,
  pair,
  working,
  connecting,
  copied,
  showLink,
  problem,
  retryTime,
  connectLink,
  guideLink,
  handlePublish,
  handleConnect,
  handleCopy,
} = useStoryGuidePublish(props)

function handlePrimaryAction() {
  if (guideLink.value) void handleCopy()
  else void handlePublish()
}
</script>

<template>
  <div v-if="userStorage" class="mt-3 flex flex-col gap-1.5 border-t border-border pt-3" data-testid="story-guide-publication">
    <div v-if="pair" class="space-y-2" data-testid="story-guide-hub-setup">
      <p class="text-[13px] leading-snug">{{ t('book.detail.storyGuide.publish.about') }}</p>
      <p class="text-xs text-muted-foreground">{{ t('book.detail.storyGuide.publish.code', { code: pair.id.slice(0, 6) }) }}</p>
      <Button size="sm" variant="outline" class="h-auto min-h-[34px] w-full whitespace-normal text-[12px]" as-child>
        <a :href="connectLink" target="_blank" rel="noopener noreferrer" @click="handleConnect">
          <KeyRound aria-hidden="true" />
          {{ t('book.detail.storyGuide.publish.continueToGitHub') }}
        </a>
      </Button>
      <p v-if="connecting" role="status" class="text-xs text-muted-foreground">{{ t('book.detail.storyGuide.publish.connecting') }}</p>
    </div>
    <template v-else-if="publication?.state === 'held'">
      <p role="status" class="flex items-center gap-1.5 text-[12px] font-medium text-foreground">
        <Clock3 class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
        {{ t('book.detail.storyGuide.publish.held') }}
      </p>
      <p class="text-[11.5px] leading-snug text-muted-foreground">{{ t('book.detail.storyGuide.publish.heldHint') }}</p>
    </template>
    <template v-else>
      <Button
        size="sm"
        variant="outline"
        class="h-auto min-h-[34px] w-full rounded-lg py-1.5 text-center whitespace-normal text-[12px] shadow-none"
        :class="
          !guideLink &&
          'border-primary/40 bg-primary/10 hover:bg-primary/15 dark:border-primary/40 dark:bg-primary/10 dark:text-primary dark:hover:bg-primary/15'
        "
        :disabled="working"
        @click="handlePrimaryAction"
      >
        <Loader2 v-if="working" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <Copy v-else-if="guideLink" aria-hidden="true" />
        <Link v-else-if="connection" aria-hidden="true" />
        <KeyRound v-else aria-hidden="true" />
        <template v-if="guideLink">{{ t('book.detail.storyGuide.publish.copy') }}</template>
        <template v-else-if="connection">{{
          t(working ? 'book.detail.storyGuide.publish.working' : 'book.detail.storyGuide.publish.action')
        }}</template>
        <template v-else>{{ t(working ? 'book.detail.storyGuide.publish.preparingConnection' : 'book.detail.storyGuide.publish.connect') }}</template>
      </Button>
      <p v-if="!publication && !working" class="text-[11.5px] leading-snug break-words text-muted-foreground">
        {{
          connection
            ? t('book.detail.storyGuide.publish.publishesPublicAs', { login: `@${connection.login}` })
            : t('book.detail.storyGuide.publish.connectHint')
        }}
      </p>
    </template>
    <p :class="copied ? 'flex items-center gap-1.5 text-[11.5px] text-[var(--pill-success)]' : 'sr-only'" role="status">
      <template v-if="copied">
        <Check class="size-3.5 shrink-0" aria-hidden="true" />
        {{ t('book.detail.storyGuide.publish.copied') }}
      </template>
    </p>
    <p v-if="problem" role="alert" class="text-xs text-destructive">
      {{
        problem === 'rateLimited' && retryTime
          ? t('book.detail.storyGuide.publish.rateLimitedUntil', { time: retryTime })
          : t(`book.detail.storyGuide.publish.${problem}`)
      }}
    </p>
    <input
      v-if="showLink && guideLink"
      class="min-w-0 rounded border border-border bg-background px-2 py-1 text-xs"
      :aria-label="t('book.detail.storyGuide.publish.link')"
      :value="guideLink"
      readonly
    />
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
</template>
