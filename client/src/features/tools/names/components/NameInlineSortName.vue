<script setup lang="ts">
import { onMounted, ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Info, X } from '@lucide/vue'
import type { NameRow } from '@bookorbit/types'
import { useSortName } from '../composables/useSortName'
import NamesButton from './NamesButton.vue'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{ row: NameRow; busy: boolean }>()
const emit = defineEmits<{ save: [sortName: string | null]; cancel: [] }>()

const { t } = useI18n()

const field = ref<HTMLInputElement | null>(null)
const { typed, value, changed, hint } = useSortName(toRef(props, 'row'))

onMounted(() => field.value?.focus())

function handleSave() {
  if (changed.value) emit('save', value.value)
}

function handleCancel() {
  emit('cancel')
}
</script>

<template>
  <div class="relative z-10 w-[330px]" @keydown.esc.stop="handleCancel">
    <form class="flex items-center gap-1.5" @submit.prevent="handleSave">
      <input
        ref="field"
        v-model="typed"
        type="text"
        maxlength="500"
        autocomplete="off"
        :aria-label="t('tools.names.sortName.fieldFor', { name: row.name })"
        class="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-sm font-medium text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50"
      />
      <NamesButton type="submit" :label="t('common.save')" variant="primary" :busy="busy" :disabled="!changed" />
      <NamesIconButton :icon="X" :label="t('common.cancel')" size="md" :icon-size="15" @click="handleCancel" />
    </form>
    <div
      v-if="hint"
      class="absolute -start-[3px] top-[calc(100%+8.5px)] z-30 flex w-[318px] items-start gap-2.5 rounded-lg border border-border bg-popover p-3 shadow-lg"
    >
      <Info :size="16" class="mt-0.5 shrink-0 text-primary" aria-hidden="true" />
      <p class="text-[13px] leading-[1.5] text-foreground">{{ hint }}</p>
    </div>
  </div>
</template>
