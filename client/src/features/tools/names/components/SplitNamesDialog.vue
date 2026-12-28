<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Pencil, Plus } from '@lucide/vue'
import type { EntityType, NameId, NameRow, NameSplitGroup, NameSplitPreview } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { previewNameSplit } from '../../api/names'
import type { ChangeOptions } from '../composables/useNameChanges'
import { useLatest } from '../composables/useLatest'
import { useSplitChecklist, type SplitEntry } from '../composables/useSplitChecklist'
import { canSplit, type SplitPiece } from '../lib/pieces'
import NamesButton from './NamesButton.vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesDialog from './NamesDialog.vue'
import NamesIconButton from './NamesIconButton.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'
import SplitPieces from './SplitPieces.vue'

/** Several names to split at once, each with what it becomes, to check before anything changes. */
const props = defineProps<{
  kind: EntityType
  rows: readonly NameRow[]
  /** How many were selected. More than there are rows when the list was too long for one go. */
  total: number
  /** Null when this user's merges are not remembered, so there is nothing to choose. */
  remember: boolean | null
  phone: boolean
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [splits: NameSplitGroup[], options: ChangeOptions]; close: [] }>()

const { t } = useI18n()

const { entries, ticked, state, splits, ready, toggle, toggleAll, setPieces, togglePiece } = useSplitChecklist(props.kind, props.rows)
const updateFiles = ref(true)
const rememberIt = ref(props.remember ?? false)
const editingId = ref<NameId | null>(null)
const list = useTemplateRef('list')

const { answer, pending } = useLatest(
  () => {
    const asked = splits.value.filter((split) => split.names.length > 0)
    return asked.length > 0 ? asked : null
  },
  (asked, signal) => previewNameSplit(props.kind, asked, signal),
)

/** What was said about a name stays known while its row is not ticked. */
const known = shallowRef(new Map<string, NameSplitPreview['names'][number]['existing']>())
watch(answer, (next) => {
  if (next) known.value = new Map([...known.value, ...next.names.map(({ name, existing }) => [name, existing] as const)])
})

const title = computed(() => t(`tools.names.split.titleMany.${props.kind}`, { count: ticked.value.length }))
const lead = computed(() => {
  if (!answer.value || ticked.value.length === 0) return '\u00a0'
  const names = new Map(splits.value.flatMap((split) => split.names).map((name) => [name.toLowerCase(), name]))
  const fresh = [...names.values()].filter((name) => known.value.get(name) === null).length
  return t(`tools.names.split.leadMany.${props.kind}`, { count: names.size, fresh, books: answer.value.booksChanged })
})
const filesHint = computed(() => (answer.value ? t('tools.names.filesHint.writeNew', { count: answer.value.files }) : ''))

/** The tick box and the pencil stay level with the first line of names. */
const lineHeight = computed(() => (props.phone ? 'h-[50px]' : 'h-11'))

const isLast = (entry: SplitEntry): boolean => entry.pieces.filter((piece) => !piece.out).length <= 1
const isNew = (piece: SplitPiece): boolean => !piece.out && known.value.get(piece.name.trim()) === null

function toneOf(entry: SplitEntry, piece: SplitPiece): string {
  if (piece.out) return 'border-dashed border-border text-muted-foreground line-through hover:text-foreground'
  if (!entry.ticked) return 'border-transparent bg-muted text-muted-foreground'
  return isNew(piece)
    ? 'border-transparent bg-success/12 text-success hover:bg-success/20'
    : 'border-transparent bg-muted text-foreground hover:bg-accent'
}

function handleToggle(entry: SplitEntry) {
  toggle(entry.row.id)
}

function handlePiece(entry: SplitEntry, piece: SplitPiece) {
  togglePiece(entry.row.id, piece.key)
}

function handlePieces(entry: SplitEntry, pieces: SplitPiece[]) {
  setPieces(entry.row.id, pieces)
}

async function handleEdit(entry: SplitEntry) {
  editingId.value = entry.row.id
  await nextTick()
  const field = list.value?.querySelector<HTMLInputElement>('input[type="text"]')
  field?.focus()
  field?.closest('li')?.scrollIntoView({ block: 'nearest' })
}

async function handleDone(entry: SplitEntry) {
  if (!canSplit(entry.row, entry.pieces)) return
  setPieces(
    entry.row.id,
    entry.pieces.filter((piece) => piece.name.trim()),
  )
  editingId.value = null
  await nextTick()
  list.value?.querySelector<HTMLElement>(`[data-edit="${entry.row.id}"] button`)?.focus()
}

function handleEnter(event: KeyboardEvent, entry: SplitEntry) {
  if (!(event.target instanceof HTMLInputElement)) return
  event.preventDefault()
  void handleDone(entry)
}

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (!ready.value || pending.value) return
  emit('confirm', splits.value, { updateFiles: (answer.value?.files ?? 0) > 0 && updateFiles.value, remember: rememberIt.value })
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :width="640" :busy="busy" @close="handleClose">
    <p v-if="total > rows.length" class="mb-3 text-sm text-foreground">
      {{ t('tools.names.split.firstOnes', { shown: formatNumber(rows.length), total: formatNumber(total) }) }}
    </p>
    <div class="rounded-md border border-border">
      <div class="flex min-h-10 items-center gap-3 border-b border-border bg-secondary px-3 py-1.5">
        <NamesCheckbox :checked="state === 'all'" :mixed="state === 'some'" :label="t('tools.names.split.toggleAll')" @toggle="toggleAll" />
        <span class="shrink-0 text-xs font-semibold tabular-nums text-foreground">{{
          t('tools.names.split.ticked', { ticked: formatNumber(ticked.length), count: rows.length })
        }}</span>
        <span class="ms-auto text-end text-xs text-muted-foreground">{{ t('tools.names.split.pick') }}</span>
      </div>
      <ul ref="list" class="max-h-[45dvh] overflow-y-auto">
        <li v-for="entry in entries" :key="entry.row.id" class="flex min-h-11 items-start gap-3 border-b border-border px-3 last:border-b-0">
          <span class="flex items-center" :class="lineHeight">
            <NamesCheckbox :checked="entry.ticked" :label="t('tools.names.select', { name: entry.row.name })" @toggle="handleToggle(entry)" />
          </span>
          <div
            v-if="editingId === entry.row.id"
            class="min-w-0 flex-1"
            :class="phone ? 'py-[15px]' : 'py-3'"
            @keydown.esc.stop.prevent="handleDone(entry)"
            @keydown.enter="handleEnter($event, entry)"
          >
            <p class="mb-2 text-[13px] leading-[1.5] wrap-anywhere text-foreground">{{ entry.row.name }}</p>
            <SplitPieces :pieces="entry.pieces" :known="known" :min="1" :phone="phone" :narrow="phone" @change="handlePieces(entry, $event)">
              <template #actions>
                <NamesButton
                  :label="t('tools.names.split.done')"
                  variant="primary"
                  :icon="Check"
                  :disabled="!canSplit(entry.row, entry.pieces)"
                  class="ms-auto"
                  @click="handleDone(entry)"
                />
              </template>
            </SplitPieces>
          </div>
          <template v-else>
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 self-center py-2">
              <button
                v-for="piece in entry.pieces"
                :key="piece.key"
                type="button"
                class="inline-flex max-w-full items-center gap-1 rounded-md border text-start text-[13px] leading-5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :class="[phone ? 'px-2.5 py-1.5' : 'px-2 py-0.5', toneOf(entry, piece)]"
                :aria-pressed="!piece.out"
                :title="piece.out ? t('tools.names.split.addBack', { name: piece.name }) : t('tools.names.leaveOut', { name: piece.name })"
                :disabled="!entry.ticked || (!piece.out && isLast(entry))"
                @click="handlePiece(entry, piece)"
              >
                <Plus v-if="isNew(piece)" :size="11" class="shrink-0" aria-hidden="true" />
                <span class="min-w-0 wrap-anywhere">{{ piece.name }}</span>
                <span v-if="isNew(piece)" class="sr-only">{{ t('tools.names.split.new') }}</span>
              </button>
            </div>
            <span class="flex items-center" :class="lineHeight" :data-edit="entry.row.id">
              <NamesIconButton
                :icon="Pencil"
                :label="t('tools.names.split.correct', { name: entry.row.name })"
                :disabled="!entry.ticked || editingId !== null"
                :size="phone ? 'lg' : 'sm'"
                @click="handleEdit(entry)"
              />
            </span>
          </template>
        </li>
      </ul>
    </div>
    <div class="mt-3 divide-y divide-border">
      <NamesSwitchRow v-if="answer?.files !== 0" v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="filesHint || '\u00a0'" />
      <NamesSwitchRow
        v-if="remember !== null"
        v-model="rememberIt"
        :label="t('tools.names.rememberIt')"
        :hint="t('tools.names.split.rememberHintMany')"
      />
    </div>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="t('tools.names.selection.split', { count: ticked.length })"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :busy="busy"
        :disabled="!ready || !answer"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
