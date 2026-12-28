<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useElementSize, useMediaQuery } from '@vueuse/core'
import { Check, CircleAlert, EqualNot, GitMerge, Layers, Plus, SearchX, Split, Trash2 } from '@lucide/vue'
import {
  NAMES_MAX_PAGE_SIZE,
  Permission,
  type BlockedGenre,
  type EntityType,
  type KeptApartPair,
  type LookAlikePair,
  type NameDeleteRequest,
  type NameFilter,
  type NameId,
  type NameMergeGroup,
  type NameRow,
  type NameRule,
  type NameSelection,
  type NameSort,
  type NameSplitGroup,
  type SimilarName,
} from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useDeferredLoading } from '@/composables/useDeferredLoading'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { formatNumber } from '@/i18n/formatters'
import { fetchLookAlikes, fetchNames } from '../../api/names'
import BlockGenreDialog from '../components/BlockGenreDialog.vue'
import DeleteNamesDialog from '../components/DeleteNamesDialog.vue'
import EditNameDialog from '../components/EditNameDialog.vue'
import LookAlikeTable from '../components/LookAlikeTable.vue'
import MergeGroupsDialog from '../components/MergeGroupsDialog.vue'
import MergeNamesDialog from '../components/MergeNamesDialog.vue'
import NamePanel from '../components/NamePanel.vue'
import NameRuleDialog from '../components/NameRuleDialog.vue'
import NamesButton from '../components/NamesButton.vue'
import NamesChecked from '../components/NamesChecked.vue'
import NamesEmpty from '../components/NamesEmpty.vue'
import NamesFilterChips from '../components/NamesFilterChips.vue'
import NamesPager from '../components/NamesPager.vue'
import NamesPhoneList from '../components/NamesPhoneList.vue'
import NamesPhoneTop from '../components/NamesPhoneTop.vue'
import NamesRail from '../components/NamesRail.vue'
import NamesSearch from '../components/NamesSearch.vue'
import NamesSelectionStrip from '../components/NamesSelectionStrip.vue'
import NamesSkeleton from '../components/NamesSkeleton.vue'
import NamesTable, { type EditedName } from '../components/NamesTable.vue'
import NamesToast from '../components/NamesToast.vue'
import RememberedTables from '../components/RememberedTables.vue'
import SameNameFoot from '../components/SameNameFoot.vue'
import SameNameTable from '../components/SameNameTable.vue'
import SplitNameDialog from '../components/SplitNameDialog.vue'
import SplitNamesDialog from '../components/SplitNamesDialog.vue'
import { useNameChanges, type ChangeOptions } from '../composables/useNameChanges'
import { useNameDetail } from '../composables/useNameDetail'
import { useNamesAddress } from '../composables/useNamesAddress'
import { useNamesFoot } from '../composables/useNamesFoot'
import { useNamesList } from '../composables/useNamesList'
import { usePicked } from '../composables/usePicked'
import { useRememberMerges } from '../composables/useRememberMerges'
import { useSameNameGroups, type CheckedGroup } from '../composables/useSameNameGroups'
import { kindOf, type SortOrder } from '../lib/address'
import { canMergeCount, clusterPairs, pairKey, toMergeName, type MergeName } from '../lib/groups'
import { isRemembered, type NamesSection } from '../lib/kinds'
import type { NameAction } from '../lib/table'

type OpenDialog =
  | { type: 'merge'; kind: EntityType; names: MergeName[]; keepId?: NameId }
  | { type: 'merge-groups'; kind: EntityType; groups: MergeName[][] }
  | { type: 'split'; kind: EntityType; row: NameRow }
  | { type: 'split-many'; kind: EntityType; rows: NameRow[]; total: number }
  | { type: 'delete'; kind: EntityType; selection: NameSelection; count: number; name?: string; bookCount?: number }
  | { type: 'edit'; kind: EntityType; row: NameRow; field: EditedName['field'] }
  | { type: 'rule'; rule: NameRule | null }
  | { type: 'block' }

const { t } = useI18n()
const { hasPermission } = usePermissions()

/* ---------- What is shown ---------- */

const { address, change, sectionLocation, showFilter, showSection } = useNamesAddress()
const { content, counts, summary, loading, failed, outdated, load, reload } = useNamesList(address)
const { detail, target: openTarget, failed: detailFailed, load: loadDetail } = useNameDetail(address, closePanel)

const page = useTemplateRef('page')
const { width } = useElementSize(page)
const phoneScreen = useMediaQuery('(max-width: 767px)')
/** Between a phone and a wide window the sidebar can leave too little room for a table. */
const phone = computed(() => phoneScreen.value || (width.value > 0 && width.value < 900))
const panelOver = computed(() => width.value > 0 && width.value < 1060)
const sortNames = computed(() => width.value === 0 || width.value >= 940)
const sidePanel = computed(() => openTarget.value !== null && !phone.value)
const narrow = computed(() => sidePanel.value && !panelOver.value)
const tableOpenId = computed(() => (narrow.value ? address.value.openId : null))

const kind = computed(() => kindOf(address.value.section))
const rowsContent = computed(() => (content.value?.shape === 'rows' ? content.value : null))
const sameContent = computed(() => (content.value?.shape === 'same' ? content.value : null))
const similarContent = computed(() => (content.value?.shape === 'similar' ? content.value : null))
const rememberedContent = computed(() => {
  const shown = content.value
  return shown && (shown.shape === 'merges' || shown.shape === 'kept-apart' || shown.shape === 'blocked-genres') ? shown : null
})

const rows = computed(() => rowsContent.value?.data.items ?? [])
const pairs = computed(() => similarContent.value?.data.pairs ?? [])
const rowsPicked = usePicked(
  rows,
  computed(() => rowsContent.value?.data.total ?? 0),
  (row) => row.id,
)
const pairsPicked = usePicked(
  pairs,
  computed(() => similarContent.value?.data.total ?? 0),
  pairKey,
)
const same = useSameNameGroups(
  computed(() => sameContent.value?.kind ?? null),
  computed(() => sameContent.value?.data ?? null),
)

const canBlock = computed(() => hasPermission(Permission.ManageMetadataConfig))
const canRemember = computed(() => hasPermission(Permission.ManageLibraries))
const remembers = useRememberMerges(canRemember, content)
const rememberChoice = computed(() => (canRemember.value ? remembers.value : null))

const showSkeleton = useDeferredLoading(computed(() => loading.value && outdated.value))
const footText = useNamesFoot(content, narrow)
const isEmpty = computed(() => {
  const shown = content.value
  return shown !== null && shown.data.total === 0
})
const paged = computed(() => {
  const shown = content.value
  return shown && shown.shape !== 'same' ? shown.data : { page: 1, pageSize: address.value.pageSize, total: 0 }
})
const searchLabel = computed(() => t(`tools.names.search.${address.value.section}`))
const addLabel = computed(() => {
  if (address.value.section === 'merges') return t('tools.names.rules.addTitle')
  return address.value.section === 'blocked-genres' ? t('tools.names.blocked.addTitle') : ''
})

const emptyState = computed(() => {
  const shown = content.value
  if (!shown) return null
  if (shown.search) return { icon: SearchX, good: false, title: t('tools.names.empty.search', { search: shown.search }), text: '' }
  if (shown.shape === 'same')
    return { icon: Check, good: true, title: t(`tools.names.empty.same.${shown.kind}`), text: t('tools.names.empty.byThemselves') }
  if (shown.shape === 'similar') return { icon: Check, good: true, title: t('tools.names.empty.similar'), text: t('tools.names.empty.byThemselves') }
  if (shown.shape !== 'rows')
    return { icon: Check, good: false, title: t(`tools.names.empty.${shown.shape}.title`), text: t(`tools.names.empty.${shown.shape}.text`) }
  if (shown.filter === 'all') return { icon: SearchX, good: false, title: t('tools.names.empty.all'), text: t('tools.names.empty.allText') }
  return { icon: Check, good: true, title: t(`tools.names.empty.${shown.filter}`), text: t('tools.names.empty.byThemselves') }
})
const offerLookAlikes = computed(() => content.value?.shape === 'same' && !content.value.search && (counts.value?.similar ?? 0) > 0)

/* ---------- Moving around ---------- */

const editing = shallowRef<EditedName | null>(null)
const dialog = shallowRef<OpenDialog | null>(null)
/** Dialogs and sheets sit outside the page, so they have to go when another tool is opened. */
const shown = ref(true)

function clearPicked() {
  rowsPicked.clear()
  pairsPicked.clear()
}

watch(
  () => JSON.stringify([address.value.section, address.value.filter, address.value.search]),
  () => {
    clearPicked()
    editing.value = null
  },
)
watch([() => address.value.page, () => address.value.pageSize], scrollToTop)
watch(content, () => {
  if (editing.value && !rows.value.some((row) => row.id === editing.value?.id)) editing.value = null
})

async function scrollToTop() {
  await nextTick()
  page.value?.querySelector('[data-names-scroll]')?.scrollTo({ top: 0 })
}

let mounted = false
onMounted(() => {
  mounted = true
  void reload()
})
onActivated(() => {
  shown.value = true
  if (mounted && content.value) void refresh()
})
onDeactivated(() => {
  shown.value = false
  dialog.value = null
  editing.value = null
})

function handleSearch(search: string) {
  change({ search, page: 1, openId: null })
}

function handleSort(sort: NameSort, order: SortOrder) {
  change({ sort, order, page: 1 })
}

function handlePage(next: number) {
  change({ page: next })
}

function handlePageSize(pageSize: number) {
  change({ pageSize, page: 1 })
}

function handleFilter(filter: NameFilter) {
  showFilter(filter)
}

function handleSection(section: NamesSection) {
  showSection(section)
}

function handleSeeLookAlikes() {
  showFilter('similar')
}

function handleClearSearch() {
  handleSearch('')
}

function handleRetry() {
  void load()
}

function openPanel(id: NameId) {
  editing.value = null
  if (address.value.openId === id && !phone.value) closePanel()
  else change({ openId: id }, { step: address.value.openId === null })
}

function closePanel() {
  if (address.value.openId !== null) change({ openId: null })
}

function handleOpenRow(row: NameRow) {
  openPanel(row.id)
}

function handleRetryDetail() {
  void loadDetail()
}

/* ---------- Changing things ---------- */

async function refresh() {
  await Promise.all([reload(), loadDetail()])
}

const changes = useNameChanges(refresh)
const { busy, notice, dismissNotice } = changes

function closeDialog() {
  dialog.value = null
}

async function finish(done: Promise<boolean>, { keepPicked = false }: { keepPicked?: boolean } = {}) {
  if (!(await done)) return
  dialog.value = null
  editing.value = null
  if (!keepPicked) clearPicked()
}

function askMerge(names: MergeName[], keepId?: NameId) {
  if (kind.value) dialog.value = { type: 'merge', kind: kind.value, names, keepId }
}

function askEdit(row: NameRow, field: EditedName['field']) {
  if (!kind.value) return
  const inRow =
    !phone.value && rows.value.some((other) => other.id === row.id) && (field === 'name' || (address.value.filter !== 'several' && sortNames.value))
  if (!inRow) {
    dialog.value = { type: 'edit', kind: kind.value, row, field }
    return
  }
  closePanel()
  editing.value = { id: row.id, field }
}

function handleAct(action: NameAction, row: NameRow) {
  if (!kind.value) return
  if (action === 'rename') askEdit(row, 'name')
  else if (action === 'sort-name') askEdit(row, 'sortName')
  else if (action === 'merge') askMerge([toMergeName(row)])
  else if (action === 'split') dialog.value = { type: 'split', kind: kind.value, row }
  else if (action === 'delete')
    dialog.value = { type: 'delete', kind: kind.value, selection: { ids: [row.id] }, count: 1, name: row.name, bookCount: row.bookCount }
}

function handlePanelAct(action: NameAction) {
  if (detail.value) handleAct(action, detail.value)
}

function handleGroupAct(action: NameAction, group: CheckedGroup) {
  const names = [group.keep, ...group.rest]
  if (action === 'merge') askMerge(names.map(toMergeName), group.keep.id)
  else if (action === 'keep-apart' && kind.value) void finish(changes.keepApart(kind.value, [names]))
}

function handleMergeWith(other: SimilarName) {
  if (detail.value) askMerge([toMergeName(detail.value), toMergeName(other)])
}

function handleKeepSimilarApart(other: SimilarName) {
  if (detail.value) void finish(changes.keepApart(detail.value.kind, [[detail.value, other]]), { keepPicked: true })
}

function handleMergePair(pair: LookAlikePair) {
  askMerge([toMergeName(pair.name), toMergeName(pair.other)])
}

function handleKeepPairApart(pair: LookAlikePair) {
  if (kind.value) void finish(changes.keepApart(kind.value, [[pair.name, pair.other]]))
}

const gathering = ref(false)
const pickedTooMany = computed(() => !canMergeCount(rowsPicked.count.value))

const offerSplit = computed(() => rowsContent.value?.filter === 'several')
/** A longer list is split in goes, since nobody can check it at once. */
const splitCount = computed(() => Math.min(rowsPicked.count.value, NAMES_MAX_PAGE_SIZE))

/** "All matches" reaches past the page on screen, so the rest is fetched before it can be shown. */
async function pickedRows(): Promise<NameRow[]> {
  if (!rowsPicked.allMatching.value || !kind.value) return rowsPicked.items.value
  gathering.value = true
  try {
    const { filter, search, sort, order } = address.value
    return (await fetchNames(kind.value, { filter, search, sort, order, page: 1, pageSize: NAMES_MAX_PAGE_SIZE })).items
  } catch {
    failed.value = true
    return []
  } finally {
    gathering.value = false
  }
}

async function handleMergePicked() {
  if (pickedTooMany.value || gathering.value) return
  const picked = await pickedRows()
  if (picked.length > 0) askMerge(picked.map(toMergeName))
}

async function handleSplitPicked() {
  if (gathering.value) return
  const total = rowsPicked.count.value
  const picked = (await pickedRows()).slice(0, NAMES_MAX_PAGE_SIZE)
  if (!kind.value || picked.length === 0) return
  if (picked.length === 1) handleAct('split', picked[0]!)
  else dialog.value = { type: 'split-many', kind: kind.value, rows: picked, total }
}

function pickedSelection(): NameSelection {
  const { filter, search } = address.value
  return rowsPicked.allMatching.value ? { match: { filter, ...(search ? { search } : {}) } } : { ids: rowsPicked.items.value.map((row) => row.id) }
}

function handleDeletePicked() {
  if (!kind.value) return
  const [only, ...others] = rowsPicked.items.value
  if (only && others.length === 0 && !rowsPicked.allMatching.value) {
    handleAct('delete', only)
    return
  }
  dialog.value = { type: 'delete', kind: kind.value, selection: pickedSelection(), count: rowsPicked.count.value }
}

function handleDeleteAll() {
  const shownRows = rowsContent.value
  if (!shownRows) return
  const { filter, search, data } = shownRows
  dialog.value = {
    type: 'delete',
    kind: shownRows.kind,
    selection: { match: { filter, ...(search ? { search } : {}) } },
    count: data.total,
    bookCount: 0,
  }
}

async function pickedPairs(): Promise<LookAlikePair[]> {
  if (!pairsPicked.allMatching.value || !kind.value) return pairsPicked.items.value
  gathering.value = true
  try {
    const found = await fetchLookAlikes(kind.value, { search: address.value.search, page: 1, pageSize: NAMES_MAX_PAGE_SIZE })
    return found.pairs
  } catch {
    failed.value = true
    return []
  } finally {
    gathering.value = false
  }
}

async function handleMergePairs() {
  const picked = await pickedPairs()
  if (!kind.value || picked.length === 0) return
  const groups = clusterPairs(picked, kind.value)
  if (groups.length === 1) askMerge(groups[0]!)
  else dialog.value = { type: 'merge-groups', kind: kind.value, groups }
}

async function handleKeepPairsApart() {
  const picked = await pickedPairs()
  if (kind.value && picked.length > 0)
    await finish(
      changes.keepApart(
        kind.value,
        picked.map((pair) => [pair.name, pair.other]),
      ),
    )
}

function handleMergeSame() {
  const shownGroups = sameContent.value
  if (!shownGroups || same.requests.value.length === 0) return
  const updateFiles = same.updateFiles.value && (same.preview.value?.files ?? 0) > 0
  void finish(changes.merge(shownGroups.kind, same.requests.value, { updateFiles }))
}

function handleSaveName(row: NameRow, name: string, updateFiles: boolean) {
  if (kind.value) void finish(changes.rename(kind.value, row.id, name, updateFiles), { keepPicked: true })
}

function handleSaveSortName(row: NameRow, sortName: string | null) {
  void finish(changes.setSortName(Number(row.id), row.name, sortName), { keepPicked: true })
}

function handleUseSortName(sortName: string) {
  if (detail.value) handleSaveSortName(detail.value, sortName)
}

async function handleCancelEdit() {
  const id = editing.value?.id
  editing.value = null
  await nextTick()
  const names = page.value?.querySelectorAll<HTMLElement>('[data-name-id]') ?? []
  ;[...names].find((element) => element.dataset.nameId === String(id))?.focus()
}

function handleConfirmMerge(group: NameMergeGroup, options: ChangeOptions) {
  if (dialog.value?.type === 'merge') void finish(changes.merge(dialog.value.kind, [group], options))
}

function handleConfirmMergeGroups(groups: NameMergeGroup[], options: ChangeOptions) {
  if (dialog.value?.type === 'merge-groups') void finish(changes.merge(dialog.value.kind, groups, options))
}

function handleConfirmSplit(names: string[], options: ChangeOptions) {
  if (dialog.value?.type === 'split') void finish(changes.split(dialog.value.kind, [{ id: Number(dialog.value.row.id), names }], options))
}

function handleConfirmSplits(splits: NameSplitGroup[], options: ChangeOptions) {
  if (dialog.value?.type === 'split-many') void finish(changes.split(dialog.value.kind, splits, options))
}

function handleConfirmDelete(request: NameDeleteRequest) {
  if (dialog.value?.type === 'delete') void finish(changes.remove(dialog.value.kind, request))
}

function handleConfirmRename(name: string, updateFiles: boolean) {
  if (dialog.value?.type === 'edit') handleSaveName(dialog.value.row, name, updateFiles)
}

function handleConfirmSortName(sortName: string | null) {
  if (dialog.value?.type === 'edit') handleSaveSortName(dialog.value.row, sortName)
}

function handleAdd() {
  dialog.value = address.value.section === 'merges' ? { type: 'rule', rule: null } : { type: 'block' }
}

function handleEditRule(rule: NameRule) {
  dialog.value = { type: 'rule', rule }
}

function handleForgetRule(rule: NameRule) {
  void changes.forgetRule(rule)
}

function handleConfirmRule(rule: { id: number | null; kind: EntityType; from: string; to: string[] }) {
  void finish(changes.saveRule(rule))
}

function handleConfirmBlock(name: string) {
  void finish(changes.block(name))
}

function handleMatchAgain(pair: KeptApartPair) {
  void changes.matchAgain(pair)
}

function handleAllow(genre: BlockedGenre) {
  void changes.allow(genre.name)
}

async function handleRemember(on: boolean) {
  remembers.value = on
  if (!(await changes.remember(on))) remembers.value = !on
}
</script>

<template>
  <div ref="page" class="h-full">
    <div v-if="phone" class="flex h-full flex-col">
      <NamesPhoneTop
        :section="address.section"
        :summary="summary"
        :search="address.search"
        :search-label="searchLabel"
        :add-label="addLabel"
        @pick="handleSection"
        @search="handleSearch"
        @add="handleAdd"
      />
      <NamesFilterChips v-if="kind" :filter="address.filter" :counts="counts" phone class="-mx-4 flex-none px-4 py-3" @pick="handleFilter" />
      <div v-else class="h-3 flex-none"></div>

      <div class="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card" data-names-scroll :aria-busy="loading || undefined">
        <NamesSkeleton v-if="showSkeleton" phone />
        <NamesEmpty v-else-if="failed && outdated" :icon="CircleAlert" :title="t('tools.names.loadFailed')" class="h-full">
          <NamesButton :label="t('common.retry')" size="touch" @click="handleRetry" />
        </NamesEmpty>
        <NamesEmpty v-else-if="isEmpty && emptyState" v-bind="emptyState" class="h-full">
          <NamesButton v-if="content?.search" :label="t('tools.names.clearSearch')" size="touch" @click="handleClearSearch" />
          <NamesButton
            v-else-if="offerLookAlikes"
            :label="t('tools.names.empty.seeLookAlikes', { count: counts?.similar ?? 0 })"
            :icon="Layers"
            size="touch"
            @click="handleSeeLookAlikes"
          />
        </NamesEmpty>
        <template v-else-if="content">
          <NamesPhoneList
            :content="content"
            :groups="same.groups.value"
            :ticked="rowsPicked.has"
            :busy="busy"
            @open="openPanel"
            @toggle="rowsPicked.toggle"
            @toggle-group="same.toggle"
            @swap="same.swap"
            @merge-pair="handleMergePair"
            @keep-apart="handleKeepPairApart"
            @edit-rule="handleEditRule"
            @forget-rule="handleForgetRule"
            @match-again="handleMatchAgain"
            @allow="handleAllow"
          />
          <div
            v-if="content.shape === 'merges'"
            class="flex h-[60px] items-center justify-between gap-4 border-t border-border px-4 text-sm font-medium text-foreground"
          >
            {{ t('tools.names.rules.remember') }}
            <ToggleSwitch :model-value="remembers" :aria-label="t('tools.names.rules.remember')" @update:model-value="handleRemember" />
          </div>
          <NamesPager
            v-if="paged.total > paged.pageSize"
            :text="
              t('tools.names.foot.short', {
                from: formatNumber((paged.page - 1) * paged.pageSize + 1),
                to: formatNumber(Math.min(paged.page * paged.pageSize, paged.total)),
                total: formatNumber(paged.total),
              })
            "
            :page="paged.page"
            :page-size="paged.pageSize"
            :total="paged.total"
            @page="handlePage"
          />
        </template>
      </div>

      <SameNameFoot
        v-if="sameContent && !isEmpty"
        v-model="same.updateFiles.value"
        :ticked="same.ticked.value.length"
        :shown="same.groups.value.length"
        :total="sameContent.data.total"
        :preview="same.preview.value"
        phone
        :busy="busy"
        :narrow="false"
        @merge="handleMergeSame"
      />
      <div v-else-if="rowsPicked.count.value > 0" class="flex flex-none gap-2 pt-3 [&>*]:flex-1">
        <NamesButton
          v-if="offerSplit"
          :label="t('tools.names.selection.split', { count: splitCount })"
          variant="primary"
          size="touch"
          :icon="Split"
          :busy="gathering"
          @click="handleSplitPicked"
        />
        <NamesButton
          v-else
          :label="t('tools.names.selection.merge', { count: rowsPicked.count.value })"
          variant="primary"
          size="touch"
          :icon="GitMerge"
          :busy="gathering"
          :disabled="pickedTooMany"
          @click="handleMergePicked"
        />
        <NamesButton
          :label="t('tools.names.selection.delete', { count: rowsPicked.count.value })"
          variant="danger"
          size="touch"
          :icon="Trash2"
          @click="handleDeletePicked"
        />
      </div>
      <div v-else-if="rowsContent?.filter === 'empty' && !isEmpty" class="flex-none pt-3">
        <NamesButton
          :label="t('tools.names.deleteAll', { count: formatNumber(rowsContent.data.total) })"
          variant="danger"
          size="touch"
          :icon="Trash2"
          class="w-full"
          @click="handleDeleteAll"
        />
      </div>
    </div>

    <div v-else class="relative flex h-full overflow-hidden rounded-xl border border-border bg-card">
      <NamesRail :section="address.section" :summary="summary" :location-of="sectionLocation" />
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex min-h-14 flex-none flex-wrap items-center gap-2 border-b border-border px-3 py-[11px]">
          <NamesSearch
            :model-value="address.search"
            :label="searchLabel"
            :class="isRemembered(address.section) ? 'w-[260px]' : 'w-[190px]'"
            @update:model-value="handleSearch"
          />
          <NamesFilterChips v-if="kind" :filter="address.filter" :counts="counts" class="min-w-0" @pick="handleFilter" />
          <div v-else class="ms-auto flex items-center gap-3">
            <span v-if="address.section === 'merges'" class="inline-flex items-center gap-2 text-xs font-medium text-foreground">
              <ToggleSwitch :model-value="remembers" :aria-label="t('tools.names.rules.remember')" @update:model-value="handleRemember" />
              {{ t('tools.names.rules.remember') }}
            </span>
            <NamesButton
              v-if="addLabel"
              :label="address.section === 'merges' ? t('tools.names.rules.add') : addLabel"
              variant="primary"
              :icon="Plus"
              @click="handleAdd"
            />
          </div>
        </div>
        <div class="flex min-h-0 flex-1">
          <div class="flex min-w-0 flex-1 flex-col">
            <NamesSkeleton v-if="showSkeleton" />
            <NamesEmpty v-else-if="failed && outdated" :icon="CircleAlert" :title="t('tools.names.loadFailed')">
              <NamesButton :label="t('common.retry')" @click="handleRetry" />
            </NamesEmpty>
            <NamesEmpty v-else-if="isEmpty && emptyState" v-bind="emptyState">
              <NamesButton v-if="content?.search" :label="t('tools.names.clearSearch')" @click="handleClearSearch" />
              <NamesButton
                v-else-if="offerLookAlikes"
                :label="t('tools.names.empty.seeLookAlikes', { count: counts?.similar ?? 0 })"
                :icon="Layers"
                @click="handleSeeLookAlikes"
              />
            </NamesEmpty>
            <NamesTable
              v-else-if="rowsContent"
              :kind="rowsContent.kind"
              :filter="rowsContent.filter"
              :rows="rows"
              :total="rowsContent.data.total"
              :sort="address.sort"
              :order="address.order"
              :ticked="rowsPicked.has"
              :open-id="tableOpenId"
              :editing="editing"
              :sort-names="sortNames"
              :busy="busy"
              :loading="loading"
              @open="handleOpenRow"
              @toggle="rowsPicked.toggle"
              @toggle-page="rowsPicked.togglePage"
              @sort="handleSort"
              @act="handleAct"
              @delete-all="handleDeleteAll"
              @save-name="handleSaveName"
              @save-sort-name="handleSaveSortName"
              @cancel-edit="handleCancelEdit"
            >
              <template #strip>
                <NamesSelectionStrip
                  v-if="rowsPicked.count.value > 0"
                  :count="rowsPicked.count.value"
                  :total="rowsContent.data.total"
                  :can-pick-all="rowsPicked.canPickAll.value"
                  :all-matching="rowsPicked.allMatching.value"
                  :page-full="rowsPicked.pageState.value === 'all'"
                  :searching="rowsContent.search !== ''"
                  @pick-all="rowsPicked.pickAllMatching"
                  @clear="rowsPicked.clear"
                  @toggle-page="rowsPicked.togglePage"
                >
                  <NamesButton
                    v-if="offerSplit"
                    :label="t('tools.names.selection.split', { count: splitCount })"
                    variant="primary"
                    size="row"
                    :icon="Split"
                    :busy="gathering"
                    @click="handleSplitPicked"
                  />
                  <NamesButton
                    v-else
                    :label="t('tools.names.actions.mergeNow')"
                    variant="primary"
                    size="row"
                    :icon="GitMerge"
                    :busy="gathering"
                    :disabled="pickedTooMany"
                    @click="handleMergePicked"
                  />
                  <NamesButton :label="t('tools.names.actions.delete')" variant="danger" size="row" :icon="Trash2" @click="handleDeletePicked" />
                </NamesSelectionStrip>
              </template>
            </NamesTable>
            <SameNameTable
              v-else-if="sameContent"
              :kind="sameContent.kind"
              :groups="same.groups.value"
              :state="same.state.value"
              :open-id="tableOpenId"
              :loading="loading"
              @toggle="same.toggle"
              @toggle-all="same.toggleAll"
              @swap="same.swap"
              @open="openPanel"
              @act="handleGroupAct"
            />
            <LookAlikeTable
              v-else-if="similarContent"
              :pairs="pairs"
              :ticked="pairsPicked.has"
              :open-id="tableOpenId"
              :loading="loading"
              @toggle="pairsPicked.toggle"
              @toggle-page="pairsPicked.togglePage"
              @open="openPanel"
              @merge="handleMergePair"
              @keep-apart="handleKeepPairApart"
            >
              <template #strip>
                <NamesSelectionStrip
                  v-if="pairsPicked.count.value > 0"
                  :count="pairsPicked.count.value"
                  :total="similarContent.data.total"
                  :can-pick-all="pairsPicked.canPickAll.value"
                  :all-matching="pairsPicked.allMatching.value"
                  :page-full="pairsPicked.pageState.value === 'all'"
                  :searching="similarContent.search !== ''"
                  @pick-all="pairsPicked.pickAllMatching"
                  @clear="pairsPicked.clear"
                  @toggle-page="pairsPicked.togglePage"
                >
                  <NamesButton
                    :label="t('tools.names.actions.mergeNow')"
                    variant="primary"
                    size="row"
                    :icon="GitMerge"
                    :busy="gathering"
                    @click="handleMergePairs"
                  />
                  <NamesButton
                    :label="t('tools.names.actions.keep-apart')"
                    size="row"
                    :icon="EqualNot"
                    :disabled="busy || gathering"
                    @click="handleKeepPairsApart"
                  />
                </NamesSelectionStrip>
              </template>
            </LookAlikeTable>
            <RememberedTables
              v-else-if="rememberedContent"
              :content="rememberedContent"
              :busy="busy"
              :loading="loading"
              @edit-rule="handleEditRule"
              @forget-rule="handleForgetRule"
              @match-again="handleMatchAgain"
              @allow="handleAllow"
            />
            <div v-else class="flex-1"></div>

            <SameNameFoot
              v-if="sameContent && !isEmpty"
              v-model="same.updateFiles.value"
              :ticked="same.ticked.value.length"
              :shown="same.groups.value.length"
              :total="sameContent.data.total"
              :preview="same.preview.value"
              :phone="false"
              :busy="busy"
              :narrow="narrow"
              @merge="handleMergeSame"
            />
            <NamesPager
              v-else
              :text="footText"
              :page="paged.page"
              :page-size="paged.pageSize"
              :total="paged.total"
              :sizes="!narrow"
              @page="handlePage"
              @size="handlePageSize"
            >
              <NamesChecked v-if="similarContent && !narrow" :at="similarContent.data.checkedAt" />
            </NamesPager>
          </div>
          <NamePanel
            v-if="sidePanel"
            :detail="detail"
            :failed="detailFailed"
            :phone="false"
            :over="panelOver"
            :busy="busy"
            @close="closePanel"
            @retry="handleRetryDetail"
            @act="handlePanelAct"
            @use-sort-name="handleUseSortName"
            @merge-with="handleMergeWith"
            @keep-apart="handleKeepSimilarApart"
          />
        </div>
      </div>
    </div>

    <NamesToast :notice="notice" :phone="phone" :busy="busy" @dismiss="dismissNotice" />

    <template v-if="shown">
      <NamePanel
        v-if="phone && detail && !dialog"
        :detail="detail"
        :failed="detailFailed"
        phone
        :over="false"
        :busy="busy"
        @close="closePanel"
        @retry="handleRetryDetail"
        @act="handlePanelAct"
        @use-sort-name="handleUseSortName"
        @merge-with="handleMergeWith"
        @keep-apart="handleKeepSimilarApart"
      />
      <MergeNamesDialog
        v-if="dialog?.type === 'merge'"
        :kind="dialog.kind"
        :names="dialog.names"
        :keep-id="dialog.keepId"
        :remember="rememberChoice"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmMerge"
        @close="closeDialog"
      />
      <MergeGroupsDialog
        v-else-if="dialog?.type === 'merge-groups'"
        :kind="dialog.kind"
        :groups="dialog.groups"
        :remember="rememberChoice"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmMergeGroups"
        @close="closeDialog"
      />
      <SplitNameDialog
        v-else-if="dialog?.type === 'split'"
        :kind="dialog.kind"
        :row="dialog.row"
        :remember="rememberChoice"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmSplit"
        @close="closeDialog"
      />
      <SplitNamesDialog
        v-else-if="dialog?.type === 'split-many'"
        :kind="dialog.kind"
        :rows="dialog.rows"
        :total="dialog.total"
        :remember="rememberChoice"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmSplits"
        @close="closeDialog"
      />
      <DeleteNamesDialog
        v-else-if="dialog?.type === 'delete'"
        :kind="dialog.kind"
        :selection="dialog.selection"
        :count="dialog.count"
        :name="dialog.name"
        :book-count="dialog.bookCount"
        :can-block="canBlock"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmDelete"
        @close="closeDialog"
      />
      <EditNameDialog
        v-else-if="dialog?.type === 'edit'"
        :kind="dialog.kind"
        :row="dialog.row"
        :field="dialog.field"
        :phone="phone"
        :busy="busy"
        @rename="handleConfirmRename"
        @sort-name="handleConfirmSortName"
        @close="closeDialog"
      />
      <NameRuleDialog
        v-else-if="dialog?.type === 'rule'"
        :rule="dialog.rule"
        :phone="phone"
        :busy="busy"
        @confirm="handleConfirmRule"
        @close="closeDialog"
      />
      <BlockGenreDialog v-else-if="dialog?.type === 'block'" :phone="phone" :busy="busy" @confirm="handleConfirmBlock" @close="closeDialog" />
    </template>
  </div>
</template>
