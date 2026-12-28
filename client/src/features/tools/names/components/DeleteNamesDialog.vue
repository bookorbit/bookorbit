<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EntityType, NameDeleteRequest, NameSelection } from '@bookorbit/types'
import { previewNameDelete } from '../../api/names'
import { useLatest } from '../composables/useLatest'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'

const props = defineProps<{
  kind: EntityType
  selection: NameSelection
  count: number
  /** Set when it is one name, to call it by that. */
  name?: string
  /** On how many books it is, as the table says, until the server has counted. */
  bookCount?: number
  canBlock: boolean
  phone: boolean
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [request: NameDeleteRequest]; close: [] }>()

const { t } = useI18n()

const updateFiles = ref(true)
const block = ref(true)

const { answer } = useLatest(
  () => props.selection,
  (selection, signal) => previewNameDelete(props.kind, selection, signal),
)

const names = computed(() => answer.value?.names ?? props.count)
/** Null while it is not known yet: the dialog must not promise that no book changes. */
const books = computed(() => answer.value?.booksChanged ?? props.bookCount ?? null)
const files = computed(() => answer.value?.files ?? null)
const onBooks = computed(() => (books.value ?? 0) > 0)
const showBlock = computed(() => props.canBlock && props.kind === 'genre' && onBooks.value)
const blocks = computed(() => showBlock.value && block.value)

const title = computed(() =>
  props.name === undefined
    ? t(`tools.names.delete.title.${props.kind}`, { count: names.value })
    : t('tools.names.delete.titleOne', { name: props.name }),
)
const lead = computed(() => {
  if (books.value === null) return '\u00a0'
  if (books.value > 0) return t(`tools.names.delete.lead.${props.kind}`, { books: books.value, count: names.value })
  return t('tools.names.delete.unused', { count: names.value })
})
const confirmText = computed(() => {
  if (blocks.value) return t('tools.names.delete.confirmBlock')
  return props.name === undefined ? t('tools.names.delete.confirmCount', { count: names.value }) : t('tools.names.actions.delete')
})
const filesHint = computed(() => (files.value === null ? '' : t('tools.names.filesHint.remove', { count: files.value, names: names.value })))

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (books.value === null) return
  emit('confirm', { ...props.selection, updateFiles: (files.value ?? 0) > 0 && updateFiles.value, ...(blocks.value ? { block: true } : {}) })
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :width="onBooks ? 480 : 448" danger :busy="busy" @close="handleClose">
    <template v-if="onBooks" #default>
      <div class="divide-y divide-border border-y border-border">
        <NamesSwitchRow
          v-if="showBlock"
          v-model="block"
          :label="t('tools.names.delete.block', { count: names })"
          :hint="t('tools.names.delete.blockHint', { count: names })"
        />
        <NamesSwitchRow v-if="files !== 0" v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="filesHint || '\u00a0'" />
      </div>
    </template>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="confirmText"
        variant="danger-solid"
        :size="phone ? 'touch' : 'lg'"
        :busy="busy"
        :disabled="books === null"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
