<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EntityType, NameMergeGroup } from '@bookorbit/types'
import { previewNameMerge } from '../../api/names'
import type { ChangeOptions } from '../composables/useNameChanges'
import { useLatest } from '../composables/useLatest'
import type { MergeName } from '../lib/groups'
import NameJoins from './NameJoins.vue'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'

/** Several merges picked at once, with the name each of them keeps. */
const props = defineProps<{
  kind: EntityType
  groups: readonly MergeName[][]
  /** Null when this user's merges are not remembered, so there is nothing to choose. */
  remember: boolean | null
  phone: boolean
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [groups: NameMergeGroup[], options: ChangeOptions]; close: [] }>()

const { t } = useI18n()

const updateFiles = ref(true)
const rememberIt = ref(props.remember ?? false)
const requests = computed<NameMergeGroup[]>(() => props.groups.map((names) => ({ ids: names.map((entry) => entry.id), keepId: names[0]!.id })))
const rows = computed(() => props.groups.map((names) => ({ keep: names[0]!, rest: names.slice(1).map((entry) => entry.name) })))
const { answer } = useLatest(
  () => requests.value,
  (groups, signal) => previewNameMerge(props.kind, groups, signal),
)

const title = computed(() => t('tools.names.same.merge', { count: props.groups.length }))
const lead = computed(() =>
  answer.value ? t('tools.names.same.effect', { names: answer.value.namesGone, books: answer.value.booksChanged }) : '\u00a0',
)
const filesHint = computed(() => (answer.value ? t('tools.names.filesHint.writeKept', { count: answer.value.files }) : ''))

function handleClose() {
  emit('close')
}

function handleConfirm() {
  emit('confirm', requests.value, { updateFiles: (answer.value?.files ?? 0) > 0 && updateFiles.value, remember: rememberIt.value })
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :width="500" :busy="busy" @close="handleClose">
    <ul class="max-h-[45dvh] overflow-y-auto rounded-md border border-border">
      <li
        v-for="row in rows"
        :key="row.keep.id"
        class="grid h-[41px] grid-cols-2 items-center gap-3 border-b border-border px-3 text-sm last:border-b-0"
      >
        <span class="truncate font-medium text-foreground" :title="row.keep.name">{{ row.keep.name }}</span>
        <NameJoins :names="row.rest" />
      </li>
    </ul>
    <div class="mt-3 divide-y divide-border">
      <NamesSwitchRow v-if="answer?.files !== 0" v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="filesHint || '\u00a0'" />
      <NamesSwitchRow
        v-if="remember !== null"
        v-model="rememberIt"
        :label="t('tools.names.rememberIt')"
        :hint="t('tools.names.merge.rememberHint')"
      />
    </div>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton :label="title" variant="primary" :size="phone ? 'touch' : 'lg'" :busy="busy" :disabled="!answer" @click="handleConfirm" />
    </template>
  </NamesDialog>
</template>
