<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CHANNEL_SAMPLES, LOCALE_DIRECTIONS, type ChannelKind, type Locale } from '@bookorbit/types'

import BrandMark from '@/components/BrandMark.vue'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'
import { useChannelWords } from '../composables/useChannelWords'
import { useShownLocale } from '../composables/useShownLocale'

/** One message as the channel would send it, in the language it sends in. */
const props = withDefaults(defineProps<{ kind: ChannelKind; locale: Locale; hideDetails: boolean; hasLink: boolean; hasCover?: boolean }>(), {
  hasCover: true,
})

const { t } = useI18n()

const HEIGHTS = {
  shared: { link: 'min-h-[125px]', plain: 'min-h-[101px]' },
  personal: { link: 'min-h-[107px]', plain: 'min-h-[88px]' },
} as const
const { message } = useChannelWords()
const shownLocale = useShownLocale(() => props.locale)

const book = computed(() => CHANNEL_SAMPLES[props.kind].facts[0]?.book)
const sample = computed(() => message({ ...CHANNEL_SAMPLES[props.kind], hideDetails: props.hideDetails }, shownLocale.value))
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <span id="channel-preview-label" class="settings-label">{{ t('notificationChannels.form.preview') }}</span>
    <!-- As high as the longest one, so that hiding the details does not move what is below. -->
    <div
      role="group"
      aria-labelledby="channel-preview-label"
      class="flex items-start gap-3 rounded-lg border border-border bg-card p-3 shadow-xs"
      :class="HEIGHTS[kind][hasLink ? 'link' : 'plain']"
      :lang="shownLocale"
      :dir="LOCALE_DIRECTIONS[shownLocale]"
      data-testid="channel-preview"
    >
      <span class="inline-flex size-9 shrink-0 items-center justify-center rounded-[9px] border border-border bg-background">
        <BrandMark :size="20" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="flex items-baseline gap-2 text-[11.5px] text-muted-foreground">
          <span>BookOrbit</span>
          <span aria-hidden="true">·</span>
          <span>{{ t('notificationChannels.form.now', {}, { locale: shownLocale }) }}</span>
        </p>
        <p class="mt-px text-sm font-semibold text-foreground">{{ sample.title }}</p>
        <p
          v-for="(line, index) in sample.lines"
          :key="index"
          class="leading-[1.5]"
          :class="index === 0 ? 'text-[13px] text-foreground' : 'text-[12.5px] text-muted-foreground'"
        >
          {{ line }}
        </p>
        <span v-if="hasLink" class="mt-1.5 inline-block text-[12.5px] font-medium text-primary">{{ sample.linkLabel }}</span>
      </div>
      <div
        v-if="hasCover && !hideDetails && book"
        class="relative h-[62px] w-[42px] shrink-0 overflow-hidden rounded-[3px] shadow-xs ring-1 ring-foreground/10"
        aria-hidden="true"
      >
        <BookCoverPlaceholder :title="book.title ?? ''" :author-line="book.author" seed="channel-sample" />
      </div>
    </div>
  </div>
</template>
