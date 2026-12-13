<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { IssueDateScope } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { useSelectAll } from '../../composables/useSelectAll'
import IssueDatesCheck from './IssueDatesCheck.vue'
import IssueDatesFill from './IssueDatesFill.vue'

const props = defineProps<{ model: IssueDatesModel; stacked: boolean; selecting: boolean }>()
const emit = defineEmits<{ 'update:selecting': [selecting: boolean] }>()
const { t } = useI18n()
const { scope, allCount, undatedCount, selectedCount, total } = props.model

const segments = computed<{ scope: IssueDateScope; label: string; count: number }[]>(() => [
  { scope: 'undated', label: t('magazines.dates.tabs.undated'), count: undatedCount.value },
  { scope: 'all', label: t('magazines.dates.tabs.all'), count: allCount.value },
])

const { state: allState, label: allLabel } = useSelectAll(props.model)

function show(next: IssueDateScope) {
  void props.model.show(next)
}

function handleToggleAll() {
  props.model.toggleAll()
}

function handleToggleSelecting() {
  props.model.clearSelection()
  emit('update:selecting', !props.selecting)
}
</script>

<template>
  <div class="flex min-h-11 flex-none flex-wrap items-center gap-2.5 px-4 pb-3 min-[850px]:px-[18px]">
    <span
      class="inline-flex gap-0.5 rounded-[9px] border border-border bg-surface-2 p-0.5"
      role="group"
      :aria-label="t('magazines.dates.tabs.label')"
    >
      <button
        v-for="segment in segments"
        :key="segment.scope"
        type="button"
        :aria-pressed="scope === segment.scope"
        class="inline-flex h-[34px] items-center gap-[7px] rounded-[7px] px-[11px] text-[12.5px] font-semibold whitespace-nowrap focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-surface-4 min-[850px]:h-7"
        @click="show(segment.scope)"
      >
        {{ segment.label }} <span class="text-muted-foreground tabular-nums">{{ formatNumber(segment.count) }}</span>
      </button>
    </span>
    <span v-if="stacked" class="ms-auto flex items-center gap-3">
      <button
        type="button"
        class="h-[34px] shrink-0 rounded-[8px] px-2 text-[12.5px] font-semibold hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
        :class="{ '-me-2': !selecting }"
        :disabled="total === 0"
        @click="handleToggleSelecting"
      >
        {{ selecting ? t('magazines.dates.editor.done') : t('magazines.dates.tabs.select') }}
      </button>
      <IssueDatesCheck v-if="selecting" :checked="allState" :label="allLabel" @toggle="handleToggleAll" />
    </span>
    <IssueDatesFill v-if="selectedCount > 0" :model="model" />
    <span v-else-if="!stacked || selecting" class="text-[12.5px] text-muted-foreground min-[850px]:ms-auto">{{
      t('magazines.dates.fill.hint')
    }}</span>
  </div>
</template>
