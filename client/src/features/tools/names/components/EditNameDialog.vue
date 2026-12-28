<script setup lang="ts">
import { computed, onMounted, ref, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { GitMerge } from '@lucide/vue'
import type { EntityType, NameRow } from '@bookorbit/types'
import { useRenamePreview } from '../composables/useRenamePreview'
import { useSortName } from '../composables/useSortName'
import { strong } from '../lib/emphasis'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'
import NamesWarning from './NamesWarning.vue'

/** Renaming, or changing the sort name, where there is no room to do it in the row. */
const props = defineProps<{ kind: EntityType; row: NameRow; field: 'name' | 'sortName'; phone: boolean; busy: boolean }>()
const emit = defineEmits<{ rename: [name: string, updateFiles: boolean]; sortName: [sortName: string | null]; close: [] }>()

const { t } = useI18n()

const input = ref<HTMLInputElement | null>(null)
const naming = props.field === 'name'
const name = ref(props.row.name)
const renaming = useRenamePreview(toRef(props, 'kind'), toRef(props, 'row'), name)
const { joins, files, books, updateFiles } = renaming
const sorting = naming ? null : useSortName(toRef(props, 'row'))

const value = computed({
  get: () => (sorting ? sorting.typed.value : name.value),
  set: (next: string) => {
    if (sorting) sorting.typed.value = next
    else name.value = next
  },
})
const changed = computed(() => (sorting ? sorting.changed.value : renaming.changed.value))
const title = computed(() => (naming ? t(`tools.names.rename.title.${props.kind}`) : t('tools.names.columns.sortName')))
const lead = computed(() => (naming ? t('tools.names.bookCount', { count: props.row.bookCount }) : props.row.name))
const warning = computed(() =>
  joins.value ? t('tools.names.rename.joinsOnSave', { name: strong(joins.value.name), count: joins.value.bookCount, books: books.value }) : '',
)

onMounted(() => {
  input.value?.focus()
  if (naming) input.value?.select()
})

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (sorting) {
    if (sorting.changed.value) emit('sortName', sorting.value.value)
    return
  }
  renaming.submit(() => emit('rename', renaming.wanted.value, files.value > 0 && updateFiles.value))
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :busy="busy" @close="handleClose">
    <form @submit.prevent="handleConfirm">
      <input
        ref="input"
        v-model="value"
        type="text"
        maxlength="500"
        autocomplete="off"
        :aria-label="title"
        class="w-full min-w-0 rounded-md border border-input bg-background px-3 text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50"
        :class="phone ? 'h-11 text-base' : 'h-9 text-sm'"
      />
    </form>
    <div v-if="warning" class="mt-3"><NamesWarning :text="warning" /></div>
    <p v-if="sorting?.hint.value" class="mt-3 text-[13px] leading-[1.5] text-muted-foreground">{{ sorting.hint.value }}</p>
    <div v-if="files > 0" class="mt-2">
      <NamesSwitchRow v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="t('tools.names.filesHint.write', { count: files })" />
    </div>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="joins ? t('tools.names.actions.mergeNow') : t('common.save')"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :icon="joins ? GitMerge : null"
        :busy="busy"
        :disabled="!changed"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
