<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { EntityType, NameRow } from '@bookorbit/types'
import { previewNameSplit } from '../../api/names'
import type { ChangeOptions } from '../composables/useNameChanges'
import { useLatest } from '../composables/useLatest'
import { canSplit, keptNames, suggestPieces, toPiece, type SplitPiece } from '../lib/pieces'
import NameBookCover from './NameBookCover.vue'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'
import SplitPieces from './SplitPieces.vue'

const props = defineProps<{
  kind: EntityType
  row: NameRow
  /** Null when this user's merges are not remembered, so there is nothing to choose. */
  remember: boolean | null
  phone: boolean
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [names: string[], options: ChangeOptions]; close: [] }>()

const { t } = useI18n()

const holdsSeveral = (props.row.pieces?.length ?? 0) > 0
const pieces = ref<SplitPiece[]>(holdsSeveral ? suggestPieces(props.row, props.kind) : [toPiece(props.row.name), toPiece('')])
const updateFiles = ref(true)
const rememberIt = ref(props.remember ?? false)

const names = computed(() => keptNames(pieces.value))
const ready = computed(() => canSplit(props.row, pieces.value))
/** All but one were left out, so the long name only gets shorter. */
const shortened = computed(() => (ready.value && names.value.length === 1 ? names.value[0]! : null))

const { answer, pending } = useLatest(
  () => (names.value.length > 0 ? names.value : null),
  (next, signal) => previewNameSplit(props.kind, [{ id: Number(props.row.id), names: next }], signal),
)
const known = computed(() => new Map((answer.value?.names ?? []).map(({ name, existing }) => [name, existing])))

const title = computed(() =>
  shortened.value
    ? t('tools.names.split.shorten', { name: shortened.value })
    : t(`tools.names.split.title.${props.kind}`, { count: names.value.length }),
)
const lead = computed(() => {
  const books = answer.value?.booksChanged ?? props.row.bookCount
  return shortened.value ? t('tools.names.split.shortenLead', { count: books }) : t('tools.names.split.lead', { books, names: names.value.length })
})
const showFiles = computed(() => !answer.value || answer.value.files > 0)
const filesHint = computed(() => (answer.value ? t('tools.names.filesHint.write', { count: answer.value.files }) : ''))

function handlePieces(next: SplitPiece[]) {
  pieces.value = next
}

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (!ready.value || pending.value) return
  emit('confirm', names.value, { updateFiles: (answer.value?.files ?? 0) > 0 && updateFiles.value, remember: rememberIt.value })
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :width="500" :busy="busy" @close="handleClose">
    <form @submit.prevent="handleConfirm">
      <div class="flex items-center gap-3 rounded-md border border-border bg-background px-3 py-2.5">
        <NameBookCover v-if="answer?.book" :book="answer.book" :width="32" />
        <p class="min-w-0 flex-1 text-[13px] leading-[1.5] wrap-anywhere text-foreground">{{ row.name }}</p>
      </div>
      <div class="mt-4">
        <h3 class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{{ t('tools.names.columns.becomes') }}</h3>
        <SplitPieces class="mt-2" :pieces="pieces" :known="known" :min="holdsSeveral ? 1 : 2" :phone="phone" @change="handlePieces" />
      </div>
      <div class="mt-2 divide-y divide-border">
        <NamesSwitchRow v-if="showFiles" v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="filesHint || '\u00a0'" />
        <NamesSwitchRow
          v-if="remember !== null"
          v-model="rememberIt"
          :label="t('tools.names.rememberIt')"
          :hint="shortened ? t('tools.names.split.rememberHintShort') : t('tools.names.split.rememberHint')"
        />
      </div>
      <button type="submit" class="hidden" tabindex="-1" aria-hidden="true"></button>
    </form>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="shortened ? t('tools.names.split.shortenConfirm') : t('tools.names.split.confirm', { count: names.length })"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :busy="busy"
        :disabled="!ready"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
