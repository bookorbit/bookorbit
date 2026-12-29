<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Pencil, Split, Trash2 } from '@lucide/vue'
import type { EntityType, NameFilter, NameId, NameRow, NameSort } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import type { SortOrder } from '../lib/address'
import { keptNames, suggestPieces } from '../lib/pieces'
import { OPEN_BAR, isRowClick, rowClass, type NameAction, type NamesColumn } from '../lib/table'
import NameCuts from './NameCuts.vue'
import NameInlineRename from './NameInlineRename.vue'
import NameInlineSortName from './NameInlineSortName.vue'
import NameRowMenu from './NameRowMenu.vue'
import NameStatePills from './NameStatePills.vue'
import NamesButton from './NamesButton.vue'
import NamesCheckbox from './NamesCheckbox.vue'
import NamesIconButton from './NamesIconButton.vue'
import NamesSortHead from './NamesSortHead.vue'
import NamesTableFrame from './NamesTableFrame.vue'

export interface EditedName {
  id: NameId
  field: 'name' | 'sortName'
}

const props = defineProps<{
  kind: EntityType
  filter: NameFilter
  rows: readonly NameRow[]
  total: number
  sort: NameSort
  order: SortOrder
  ticked: (row: NameRow) => boolean
  openId: NameId | null
  editing: EditedName | null
  /** Whether there is room for the sort names. */
  sortNames: boolean
  busy: boolean
  loading: boolean
}>()

const emit = defineEmits<{
  open: [row: NameRow]
  toggle: [row: NameRow]
  togglePage: []
  sort: [sort: NameSort, order: SortOrder]
  act: [action: NameAction, row: NameRow]
  deleteAll: []
  saveName: [row: NameRow, name: string, updateFiles: boolean]
  saveSortName: [row: NameRow, sortName: string | null]
  cancelEdit: []
}>()

const { t } = useI18n()

/** With the panel open the row's own controls make room: the panel holds every one of them. */
const narrow = computed(() => props.openId !== null)
const several = computed(() => props.filter === 'several' && !narrow.value)
const withSortName = computed(() => props.kind === 'author' && props.sortNames && !several.value && !narrow.value)

/** Where all of them can be deleted, the button for that heads this column. */
const actionsPx = computed(() => (props.filter === 'empty' ? 164 : 84))

const columns = computed<NamesColumn[]>(() => {
  const sorted = (sort: NameSort) => (props.sort === sort ? props.order : null)
  const name = { key: 'name', sorted: sorted('name') }
  const books = { key: 'books', end: true, sorted: sorted('bookCount') }
  const status = { key: 'status', label: t('tools.names.columns.status') }
  if (narrow.value)
    return [
      { key: 'tick', width: 8 },
      { ...name, width: 36.5 },
      { ...books, width: 14.5 },
      { ...status, width: 41 },
    ]
  if (several.value)
    return [
      { key: 'tick', width: 5, px: 44 },
      { ...name, width: 57 },
      { key: 'becomes', width: 13, px: 124, label: t('tools.names.columns.becomes') },
      { ...books, width: 10, px: 92 },
      { key: 'actions', width: 15, px: 132, end: true },
    ]
  if (withSortName.value)
    return [
      { key: 'tick', width: 5, px: 44 },
      { ...name, width: 31 },
      { key: 'sortName', width: 21, sorted: sorted('sortName') },
      { ...books, width: 9.5, px: 92 },
      { ...status, width: 24.5, px: 166 },
      { key: 'actions', width: 9, px: 84, end: true },
    ]
  return [
    { key: 'tick', width: 5, px: 44 },
    { ...name, width: 44 },
    { ...books, width: 9, px: 92 },
    { ...status, width: 25, px: 232 },
    { key: 'actions', width: 17, px: actionsPx.value, end: true },
  ]
})

const canDeleteAll = computed(() => props.filter === 'empty' && !narrow.value && props.rows.length > 0)
const deleteAllText = computed(() => t('tools.names.deleteAll', { count: formatNumber(props.total) }))

const MENU: readonly NameAction[] = ['open', 'sort-name', 'merge', 'split', 'delete']
const SEVERAL_MENU: readonly NameAction[] = ['open', 'rename', 'sort-name', 'merge', 'delete']

const isEdited = (row: NameRow, field?: EditedName['field']): boolean =>
  props.editing?.id === row.id && (field === undefined || props.editing.field === field)

const becomesCount = (row: NameRow): number => keptNames(suggestPieces(row, props.kind)).length

function handleSort(sort: NameSort) {
  const first = sort === 'bookCount' ? 'desc' : 'asc'
  emit('sort', sort, props.sort === sort ? (props.order === 'asc' ? 'desc' : 'asc') : first)
}

function handleRowClick(event: MouseEvent, row: NameRow) {
  if (!isEdited(row) && isRowClick(event)) emit('open', row)
}

function handleOpen(row: NameRow) {
  emit('open', row)
}

function handleToggle(row: NameRow) {
  emit('toggle', row)
}

function handleTogglePage() {
  emit('togglePage')
}

function handleAct(action: NameAction, row: NameRow) {
  if (action === 'open') emit('open', row)
  else emit('act', action, row)
}

function handleDeleteAll() {
  emit('deleteAll')
}

function handleSaveName(row: NameRow, name: string, updateFiles: boolean) {
  emit('saveName', row, name, updateFiles)
}

function handleSaveSortName(row: NameRow, sortName: string | null) {
  emit('saveSortName', row, sortName)
}

function handleCancelEdit() {
  emit('cancelEdit')
}
</script>

<template>
  <NamesTableFrame :columns="columns" :label="t(`tools.names.sections.${kind}`)" :busy="loading">
    <template #head-tick>
      <NamesCheckbox :checked="false" :label="t('tools.names.selection.togglePage')" @toggle="handleTogglePage" />
    </template>
    <template #head-name>
      <template v-if="several">{{ t('tools.names.columns.name') }}</template>
      <NamesSortHead v-else :label="t('tools.names.columns.name')" :sorted="sort === 'name' ? order : null" @click="handleSort('name')" />
    </template>
    <template #head-sortName>
      <NamesSortHead :label="t('tools.names.columns.sortName')" :sorted="sort === 'sortName' ? order : null" @click="handleSort('sortName')" />
    </template>
    <template #head-books>
      <NamesSortHead :label="t('tools.names.columns.books')" :sorted="sort === 'bookCount' ? order : null" @click="handleSort('bookCount')" />
    </template>
    <template #head-actions>
      <NamesButton v-if="canDeleteAll" :label="deleteAllText" variant="danger" size="row" :icon="Trash2" @click="handleDeleteAll" />
      <span v-else class="sr-only">{{ t('tools.names.columns.actions') }}</span>
    </template>

    <tr
      v-for="row in rows"
      :key="row.id"
      :class="rowClass({ open: row.id === openId, on: ticked(row) || isEdited(row) })"
      :aria-current="row.id === openId || undefined"
      @click="handleRowClick($event, row)"
    >
      <td class="px-3" :class="row.id === openId ? OPEN_BAR : ''">
        <NamesCheckbox :checked="ticked(row)" :label="t('tools.names.select', { name: row.name })" @toggle="handleToggle(row)" />
      </td>
      <td class="px-3">
        <NameInlineRename
          v-if="isEdited(row, 'name')"
          :kind="kind"
          :row="row"
          :busy="busy"
          @save="(name, updateFiles) => handleSaveName(row, name, updateFiles)"
          @cancel="handleCancelEdit"
        />
        <button
          v-else
          type="button"
          class="block max-w-full truncate rounded-xs text-start font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          :title="row.name"
          :data-name-id="row.id"
          @click="handleOpen(row)"
        >
          <NameCuts v-if="several && row.pieces" :pieces="row.pieces" :separators="row.separators ?? []" />
          <template v-else>{{ row.name }}</template>
        </button>
      </td>
      <td v-if="withSortName" class="px-3">
        <NameInlineSortName
          v-if="isEdited(row, 'sortName')"
          :row="row"
          :busy="busy"
          @save="(sortName) => handleSaveSortName(row, sortName)"
          @cancel="handleCancelEdit"
        />
        <span v-else-if="row.sortName" class="block truncate text-foreground" :title="row.sortName">{{ row.sortName }}</span>
        <span v-else class="text-muted-foreground">{{ t('tools.names.sortName.notSet') }}</span>
      </td>
      <td v-if="several" class="px-3">
        <span class="text-foreground">{{ t(`tools.names.count.${kind}`, { count: becomesCount(row) }) }}</span>
      </td>
      <td class="px-3 text-end">
        <span v-if="!isEdited(row, 'sortName')" class="tabular-nums" :class="row.bookCount > 0 ? 'text-foreground' : 'text-muted-foreground'">{{
          formatNumber(row.bookCount)
        }}</span>
      </td>
      <td v-if="!several" class="ps-3">
        <NameStatePills v-if="!isEdited(row, 'sortName')" :states="row.states" :tight="withSortName" />
      </td>
      <td v-if="!narrow" class="px-3 text-end">
        <div v-if="!isEdited(row, 'name')" class="flex items-center justify-end gap-0.5">
          <NamesButton
            v-if="several"
            :label="t('tools.names.actions.split')"
            :aria-label="t('tools.names.splitName', { name: row.name })"
            size="row"
            :icon="Split"
            @click="handleAct('split', row)"
          />
          <NamesIconButton v-else :icon="Pencil" :label="t('tools.names.renameName', { name: row.name })" @click="handleAct('rename', row)" />
          <NameRowMenu
            :id="row.id"
            :kind="kind"
            :name="row.name"
            :actions="several ? SEVERAL_MENU : MENU"
            @pick="(action) => handleAct(action, row)"
          />
        </div>
      </td>
    </tr>

    <template #strip><slot name="strip" /></template>
  </NamesTableFrame>
</template>
