<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { DIALOG_BUTTON } from './styles'

const props = defineProps<{ model: IssueDatesModel }>()
const { t } = useI18n()
const { offered, work } = props.model

const text = computed(() =>
  offered.value.complete ? t('magazines.dates.offer.some', { count: offered.value.count }) : t('magazines.dates.offer.unknown'),
)

function handleUse() {
  void props.model.acceptAllSuggestions()
}
</script>

<template>
  <div
    class="flex min-h-[66px] flex-none flex-col items-stretch gap-2.5 rounded-[10px] border border-volume-reading/50 bg-[color-mix(in_srgb,var(--volume-reading)_11%,var(--card))] p-3 text-[13px] leading-[18px] min-[850px]:flex-row min-[850px]:items-center min-[850px]:gap-[18px] min-[850px]:py-2.5 min-[850px]:ps-3.5"
  >
    <span class="min-w-0 flex-1">{{ text }}</span>
    <Button variant="outline" :class="DIALOG_BUTTON" :disabled="work !== null" @click="handleUse">{{ t('magazines.dates.offer.use') }}</Button>
  </div>
</template>
