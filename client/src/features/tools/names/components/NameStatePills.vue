<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { NameState } from '@bookorbit/types'
import { STATE_ICONS, STATE_PILLS } from '../lib/states'
import NamePill from './NamePill.vue'

const props = defineProps<{
  states: readonly NameState[]
  /** Set where another column needs the room in a small table. */
  tight?: boolean
}>()

const { t } = useI18n()

function shortAt(index: number): boolean | 'small-table' {
  if (index === 0) return false
  return props.states.length > 2 || (props.tight ? 'small-table' : false)
}
</script>

<template>
  <div class="flex items-center gap-1.5">
    <NamePill
      v-for="(state, index) in states"
      :key="state"
      :label="t(`tools.names.states.${state}`)"
      :tone="STATE_PILLS[state]"
      :icon="STATE_ICONS[state]"
      :short="shortAt(index)"
    />
  </div>
</template>
