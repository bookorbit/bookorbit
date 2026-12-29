<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus, X } from '@lucide/vue'
import { NAMES_MAX_SPLIT, SPLITTABLE_NAME_KINDS, type EntityType, type NameRule } from '@bookorbit/types'
import { NAME_KINDS } from '../lib/kinds'
import NameSuggestInput from './NameSuggestInput.vue'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{ rule: NameRule | null; phone: boolean; busy: boolean }>()
const emit = defineEmits<{ confirm: [rule: { id: number | null; kind: EntityType; from: string; to: string[] }]; close: [] }>()

const { t } = useI18n()

const kindId = useId()
const kind = ref<EntityType>(props.rule?.kind ?? 'author')
const from = ref(props.rule?.from ?? '')
const to = ref<string[]>(props.rule ? [...props.rule.to] : [''])

const several = computed(() => SPLITTABLE_NAME_KINDS.includes(kind.value))
const names = computed(() => [...new Set(to.value.map((name) => name.trim()).filter(Boolean))])
const ready = computed(
  () => from.value.trim() !== '' && names.value.length > 0 && !(names.value.length === 1 && names.value[0] === from.value.trim()),
)

watch(several, (allowed) => {
  if (!allowed) to.value = to.value.slice(0, 1)
})

const LABEL = 'text-xs font-semibold tracking-wider text-muted-foreground uppercase'

function handleAdd() {
  to.value = [...to.value, '']
}

function handleChange(index: number, value: string) {
  to.value = to.value.map((name, at) => (at === index ? value : name))
}

function handleRemove(index: number) {
  to.value = to.value.filter((_, at) => at !== index)
}

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (ready.value) emit('confirm', { id: props.rule?.id ?? null, kind: kind.value, from: from.value.trim(), to: names.value })
}
</script>

<template>
  <NamesDialog
    :title="rule ? t('tools.names.rules.changeTitle') : t('tools.names.rules.addTitle')"
    :lead="t('tools.names.rules.lead')"
    :phone="phone"
    :busy="busy"
    @close="handleClose"
  >
    <form class="space-y-4" @submit.prevent="handleConfirm">
      <div>
        <label :for="kindId" :class="LABEL">{{ t('tools.names.columns.kind') }}</label>
        <select
          :id="kindId"
          v-model="kind"
          :disabled="rule !== null"
          class="mt-2 h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50 disabled:opacity-50"
        >
          <option v-for="option in NAME_KINDS" :key="option" :value="option">{{ t(`tools.names.kind.${option}`) }}</option>
        </select>
      </div>
      <div>
        <p :class="LABEL">{{ t('tools.names.columns.arrivesAs') }}</p>
        <div class="mt-2"><NameSuggestInput v-model="from" :kind="kind" :label="t('tools.names.columns.arrivesAs')" @submit="handleConfirm" /></div>
      </div>
      <div>
        <p :class="LABEL">{{ t('tools.names.columns.becomes') }}</p>
        <div v-for="(name, index) in to" :key="index" class="mt-2 flex items-center gap-2">
          <NameSuggestInput
            :model-value="name"
            :kind="kind"
            :label="t('tools.names.columns.becomes')"
            @update:model-value="(value) => handleChange(index, value)"
            @submit="handleConfirm"
          />
          <NamesIconButton v-if="to.length > 1" :icon="X" :label="t('tools.names.leaveOut', { name })" @click="handleRemove(index)" />
        </div>
        <div v-if="several" class="mt-2">
          <NamesButton :label="t('tools.names.addName')" :icon="Plus" :disabled="to.length >= NAMES_MAX_SPLIT" @click="handleAdd" />
        </div>
      </div>
      <button type="submit" class="hidden" tabindex="-1" aria-hidden="true"></button>
    </form>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="t('common.save')"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :busy="busy"
        :disabled="!ready"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
