<script setup lang="ts">
import { computed } from 'vue'
import { RotateCcw, RotateCw } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'

const props = withDefaults(defineProps<{ direction: 'back' | 'forward'; seconds: number; size?: 'lg' | 'md' | 'sm' }>(), { size: 'lg' })
const emit = defineEmits<{ press: [] }>()
const { t } = useI18n()

const label = computed(() =>
  props.direction === 'back'
    ? t('audioPlayer.controls.skipBack', { seconds: props.seconds })
    : t('audioPlayer.controls.skipForward', { seconds: props.seconds }),
)
const box = computed(() => ({ lg: 'size-12', md: 'size-10', sm: 'size-9' })[props.size])
const glyph = computed(() => ({ lg: 'size-7', md: 'size-6', sm: 'size-[22px]' })[props.size])
const digits = computed(() => ({ lg: 'text-[9px]', md: 'text-[8px]', sm: 'text-[7px]' })[props.size])

function handleClick() {
  emit('press')
}
</script>

<template>
  <button
    type="button"
    :aria-label="label"
    :title="label"
    class="relative inline-flex shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :class="box"
    @click="handleClick"
  >
    <RotateCcw v-if="direction === 'back'" :class="glyph" aria-hidden="true" />
    <RotateCw v-else :class="glyph" aria-hidden="true" />
    <span aria-hidden="true" class="absolute inset-0 flex items-center justify-center pt-px font-bold tabular-nums" :class="digits">{{
      formatNumber(seconds)
    }}</span>
  </button>
</template>
