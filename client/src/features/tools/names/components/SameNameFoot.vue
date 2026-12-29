<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GitMerge } from '@lucide/vue'
import type { NameMergePreview } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import NamesButton from './NamesButton.vue'

const props = defineProps<{
  modelValue: boolean
  ticked: number
  shown: number
  total: number
  preview: NameMergePreview | null
  phone: boolean
  busy: boolean
  /** No room for the longer half of the sentence, beside an open panel. */
  narrow: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: boolean]; merge: [] }>()

const { t } = useI18n()

const tickedText = computed(() => {
  if (props.ticked === 0) return t('tools.names.same.noneTicked')
  if (props.ticked === props.total) return t('tools.names.same.allTicked', { count: props.ticked })
  return t('tools.names.same.someTicked', { ticked: props.ticked, count: props.total })
})
const effectText = computed(() =>
  props.preview && props.ticked > 0 ? t('tools.names.same.effect', { names: props.preview.namesGone, books: props.preview.booksChanged }) : '',
)
const files = computed(() => (props.ticked > 0 ? (props.preview?.files ?? 0) : 0))
const filesText = computed(() => t('tools.names.alsoFiles', { count: files.value }))
const mergeText = computed(() => t('tools.names.same.merge', { count: props.ticked }))

function handleFiles(value: boolean) {
  emit('update:modelValue', value)
}

function handleMerge() {
  emit('merge')
}
</script>

<template>
  <div v-if="phone" class="flex-none pt-3">
    <div v-if="files > 0" class="flex items-center justify-between pb-3 text-sm font-medium text-foreground">
      <span>{{ filesText }}</span>
      <ToggleSwitch :model-value="modelValue" :aria-label="filesText" @update:model-value="handleFiles" />
    </div>
    <NamesButton
      :label="mergeText"
      variant="primary"
      size="touch"
      :icon="GitMerge"
      class="w-full"
      :busy="busy"
      :disabled="ticked === 0"
      @click="handleMerge"
    />
  </div>
  <div v-else class="flex h-14 flex-none items-center gap-4 border-t border-border px-3">
    <p v-if="!narrow" role="status" class="min-w-0 truncate text-xs text-muted-foreground">
      <b class="font-semibold text-foreground">{{ tickedText }}</b> {{ effectText }}
    </p>
    <div class="ms-auto flex shrink-0 items-center gap-4">
      <span v-if="files > 0" class="inline-flex items-center gap-2 text-xs font-medium text-foreground">
        <ToggleSwitch :model-value="modelValue" :aria-label="filesText" @update:model-value="handleFiles" />
        {{ filesText }}
      </span>
      <NamesButton :label="mergeText" variant="primary" :icon="GitMerge" :busy="busy" :disabled="ticked === 0" @click="handleMerge" />
    </div>
  </div>
</template>
