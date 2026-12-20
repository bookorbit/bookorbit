<script setup lang="ts">
import { nextTick, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useResizeObserver } from '@vueuse/core'
import { ChevronDown } from '@lucide/vue'

const props = defineProps<{ text: string; compact?: boolean }>()
const expanded = defineModel<boolean>('expanded', { default: false })

const { t } = useI18n()
const textId = useId()
const copy = useTemplateRef('copy')
const disclosure = useTemplateRef('disclosure')
const overflows = ref(false)

function measureOverflow() {
  const element = copy.value
  if (!element?.clientWidth) return
  const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
  const previewLines = props.compact ? 3 : 4
  overflows.value = element.scrollHeight > Math.ceil(lineHeight * previewLines)
}

useResizeObserver(copy, measureOverflow)
watch([() => props.text, () => props.compact, expanded], measureOverflow, { flush: 'post' })

async function toggleExpanded() {
  expanded.value = !expanded.value
  if (!expanded.value) {
    await nextTick()
    disclosure.value?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  }
}
</script>

<template>
  <p
    :id="textId"
    ref="copy"
    dir="auto"
    class="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground"
    :class="expanded ? undefined : compact ? 'line-clamp-3' : 'line-clamp-4'"
  >
    {{ text }}
  </p>
  <button
    v-if="overflows"
    ref="disclosure"
    type="button"
    class="mt-1 inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-sm text-start text-xs font-semibold text-foreground underline-offset-3 hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11"
    :aria-controls="textId"
    :aria-expanded="expanded"
    @click="toggleExpanded"
  >
    {{ expanded ? t('book.detail.details.showLess') : t('book.detail.details.showMore') }}
    <ChevronDown class="size-3.5 shrink-0" :class="{ 'rotate-180': expanded }" aria-hidden="true" />
  </button>
</template>
