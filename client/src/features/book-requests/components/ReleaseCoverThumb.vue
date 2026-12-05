<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { HoverCardContent, HoverCardPortal, HoverCardRoot, HoverCardTrigger } from 'reka-ui'

/**
 * A release's cover in its row. A pointer resting on it, or focus landing on it, shows the same
 * image larger: a glance that asks the source for nothing, since it is the thumbnail the row already
 * loaded. A click opens the full-size cover, which is also the way in on a touch screen, where the
 * glance never opens.
 */
const props = defineProps<{ src: string; title: string }>()
const emit = defineEmits<{ open: []; error: [] }>()

const { t } = useI18n()
</script>

<template>
  <HoverCardRoot :open-delay="250" :close-delay="100">
    <HoverCardTrigger as-child>
      <button
        type="button"
        data-cover-open
        class="size-full cursor-zoom-in focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        :aria-label="t('bookRequests.releases.coverLightbox.open', { title: props.title })"
        @click="emit('open')"
      >
        <img :src="props.src" alt="" loading="lazy" decoding="async" class="size-full object-contain" @error="emit('error')" />
      </button>
    </HoverCardTrigger>
    <HoverCardPortal>
      <HoverCardContent
        data-cover-peek
        side="right"
        align="center"
        :side-offset="10"
        :collision-padding="12"
        class="z-50 rounded-xl border border-border bg-popover p-2 shadow-2xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 motion-reduce:animate-none"
      >
        <img :src="props.src" alt="" class="block h-auto max-h-[300px] w-auto max-w-60 rounded-lg object-contain" />
        <p class="mt-1.5 text-center text-[11px] text-muted-foreground">{{ t('bookRequests.releases.coverLightbox.peekHint') }}</p>
      </HoverCardContent>
    </HoverCardPortal>
  </HoverCardRoot>
</template>
