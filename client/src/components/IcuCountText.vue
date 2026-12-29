<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { icuCountValues, splitIcuCount } from '@/i18n/icu'

const props = defineProps<{
  count: number
  keypath: string
  /** Stands where the message says `{example}`, so each language can place it. */
  example?: string
}>()

defineSlots<{
  count(props: { value: string }): unknown
  example(props: { value: string }): unknown
}>()

const { t } = useI18n()
const EXAMPLE_MARK = '\uE002'
const parts = computed(() =>
  splitIcuCount(t(props.keypath, { ...icuCountValues(props.count), example: EXAMPLE_MARK })).flatMap(({ isCount, value }) =>
    value
      .split(EXAMPLE_MARK)
      .flatMap((text, index) => [
        ...(index > 0 ? [{ kind: 'example', value: props.example ?? '' }] : []),
        { kind: isCount ? 'count' : 'text', value: text },
      ]),
  ),
)
</script>

<template>
  <template v-for="(part, index) in parts" :key="index">
    <slot v-if="part.kind === 'count'" name="count" :value="part.value">{{ part.value }}</slot>
    <slot v-else-if="part.kind === 'example'" name="example" :value="part.value">{{ part.value }}</slot>
    <template v-else>{{ part.value }}</template>
  </template>
</template>
