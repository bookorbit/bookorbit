<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp, Check, ChevronDown, Plus, Trash2 } from '@lucide/vue'
import { isValidSeriesIndex, parseIssueNumber, parseSeriesUnit, SERIES_INDEX_MAX_LENGTH, type SeriesUnit } from '@bookorbit/types'
import InputWithSuggestions from '@/components/ui/InputWithSuggestions.vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { issueNumberValue } from '@/features/series/lib/issue-label'
import type { EditableSeriesMembership } from '../../../composables/useMetadataEditor'

const props = defineProps<{
  modelValue: EditableSeriesMembership[]
  searchFn: (q: string) => Promise<string[]>
  disabled?: boolean
  /** Shows the Kind menu. Off where several books are edited at once, which keep their own units. */
  unitEditable?: boolean
}>()

const { t } = useI18n()

const emit = defineEmits<{ 'update:modelValue': [EditableSeriesMembership[]] }>()

const NO_UNIT = 'none'
const MAGAZINE = 'magazine'

type KindOption = SeriesUnit | typeof NO_UNIT | typeof MAGAZINE

function emptyMembership(): EditableSeriesMembership {
  return props.unitEditable
    ? { seriesName: '', seriesIndex: null, expectedBookCount: null, unit: null, volumeIndex: null }
    : { seriesName: '', seriesIndex: null, expectedBookCount: null }
}

const visibleMemberships = computed<EditableSeriesMembership[]>(() => (props.modelValue.length > 0 ? props.modelValue : [emptyMembership()]))

const unitOptions = computed<{ value: KindOption; label: string }[]>(() => [
  { value: NO_UNIT, label: t('book.detail.seriesMembership.kindNone') },
  { value: 'volume', label: t('book.detail.seriesMembership.kindVolume') },
  { value: 'chapter', label: t('book.detail.seriesMembership.kindChapter') },
  { value: 'issue', label: t('book.detail.seriesMembership.kindIssue') },
  { value: MAGAZINE, label: t('book.detail.seriesMembership.kindMagazine') },
])

function kindOf(membership: EditableSeriesMembership): KindOption {
  return isMagazine(membership) ? MAGAZINE : (membership.unit ?? NO_UNIT)
}

function unitLabel(membership: EditableSeriesMembership): string {
  return unitOptions.value.find((option) => option.value === kindOf(membership))?.label ?? t('book.detail.seriesMembership.kindNone')
}

function unitButtonLabel(membership: EditableSeriesMembership): string {
  return t('book.detail.seriesMembership.kindButtonLabel', { kind: unitLabel(membership) })
}

function isUnitSelected(membership: EditableSeriesMembership, value: KindOption): boolean {
  return kindOf(membership) === value
}

/** Only a chapter or issue sits in a volume; issue numbers restart in each one. */
function showsVolumeIndex(membership: EditableSeriesMembership): boolean {
  return !!props.unitEditable && (membership.unit === 'chapter' || membership.unit === 'issue')
}

/** An issue of a magazine, which has no total to fill in. */
function isMagazine(membership: EditableSeriesMembership): boolean {
  return membership.kind === 'periodical'
}

function volumeIndexHintId(index: number): string {
  return `${idPrefix}-${getRowKey(index)}-volume-hint`
}

const idPrefix = useId()

function unitHintId(index: number): string {
  return `${idPrefix}-${getRowKey(index)}-unit-hint`
}

const rowKeys = ref<string[]>([])
let nextRowKey = 0

function createRowKey() {
  nextRowKey += 1
  return `series-membership-${nextRowKey}`
}

function syncRowKeys() {
  const visibleLength = Math.max(1, props.modelValue.length)
  if (rowKeys.value.length < visibleLength) {
    rowKeys.value = [...rowKeys.value, ...Array.from({ length: visibleLength - rowKeys.value.length }, () => createRowKey())]
    return
  }
  if (rowKeys.value.length > visibleLength) {
    rowKeys.value = rowKeys.value.slice(0, visibleLength)
  }
}

watch(() => props.modelValue.length, syncRowKeys, { immediate: true })

function getRowKey(index: number) {
  return rowKeys.value[index] ?? `series-membership-fallback-${index}`
}

function updateMembership(index: number, patch: Partial<EditableSeriesMembership>) {
  if (props.disabled) return
  if (props.modelValue.length === 0 && index === 0) {
    emit('update:modelValue', [{ ...emptyMembership(), ...patch }])
    return
  }
  const next = props.modelValue.map((membership, i) => (i === index ? { ...membership, ...patch } : membership))
  emit('update:modelValue', next)
}

function updateSeriesName(index: number, value: string | null) {
  updateMembership(index, { seriesName: value ?? '' })
}

function updateSeriesIndex(index: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value
  const membership = props.modelValue[index]
  if (!membership || !holdsDoubleNumber(index, membership)) {
    updateMembership(index, { seriesIndex: raw === '' ? null : raw })
    return
  }
  const { number, numberEnd } = parseIssueNumber(raw) ?? { number: raw === '' ? null : raw, numberEnd: null }
  updateMembership(index, { seriesIndex: number, seriesIndexEnd: numberEnd })
}

/** A magazine can have one issue for two numbers, which is kept for the first series of a book. */
function holdsDoubleNumber(index: number, membership: EditableSeriesMembership): boolean {
  return !!props.unitEditable && index === 0 && isMagazine(membership)
}

function seriesIndexText(index: number, membership: EditableSeriesMembership): string {
  if (!holdsDoubleNumber(index, membership)) return membership.seriesIndex ?? ''
  return issueNumberValue({ number: membership.seriesIndex, numberEnd: membership.seriesIndexEnd ?? null })
}

function updateUnit(index: number, value: unknown) {
  if (value === MAGAZINE) updateMembership(index, { kind: 'periodical', unit: 'issue', expectedBookCount: null })
  // Said only of a book that was an issue: for any other, the server tells a series from a magazine by its name.
  else updateMembership(index, { unit: parseSeriesUnit(value), ...(props.modelValue[index]?.kind ? { kind: 'books' as const } : {}) })
}

function updateVolumeIndex(index: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim()
  updateMembership(index, { volumeIndex: raw === '' ? null : raw })
}

function isSeriesIndexInvalid(value: string | null | undefined) {
  return value != null && !isValidSeriesIndex(value)
}

function updateExpectedBookCount(index: number, event: Event) {
  const raw = (event.target as HTMLInputElement).value
  const parsed = Number.parseInt(raw, 10)
  updateMembership(index, { expectedBookCount: raw === '' || Number.isNaN(parsed) ? null : parsed })
}

function addMembership() {
  if (props.disabled) return
  if (props.modelValue.length > 0) {
    rowKeys.value = [...rowKeys.value, createRowKey()]
  }
  emit('update:modelValue', [...props.modelValue, emptyMembership()])
}

function removeMembership(index: number) {
  if (props.disabled) return
  const next = props.modelValue.filter((_, i) => i !== index)
  rowKeys.value = next.length > 0 ? rowKeys.value.filter((_, i) => i !== index) : [createRowKey()]
  emit('update:modelValue', next)
}

function moveMembership(index: number, offset: -1 | 1) {
  if (props.disabled) return
  const target = index + offset
  if (target < 0 || target >= props.modelValue.length) return
  const next = [...props.modelValue]
  const [item] = next.splice(index, 1)
  if (!item) return
  next.splice(target, 0, item)
  const nextKeys = [...rowKeys.value]
  const [key] = nextKeys.splice(index, 1)
  if (key) {
    nextKeys.splice(target, 0, key)
    rowKeys.value = nextKeys
  }
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div v-for="(membership, index) in visibleMemberships" :key="getRowKey(index)" class="flex flex-wrap items-center gap-2">
      <button
        v-if="index === 0"
        type="button"
        class="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-input bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
        :disabled="disabled"
        :title="t('book.detail.seriesMembership.addSeries')"
        @click="addMembership"
      >
        <Plus class="size-3.5" />
      </button>
      <div v-else class="h-8 w-8 shrink-0" aria-hidden="true" />

      <InputWithSuggestions
        :model-value="membership.seriesName"
        :search-fn="searchFn"
        :disabled="disabled"
        :placeholder="t('book.detail.seriesMembership.seriesPlaceholder')"
        :class="'h-8 min-w-24 flex-[3_1_12rem] rounded-lg border border-input bg-background px-3 text-sm outline-none transition-shadow focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50'"
        @update:model-value="updateSeriesName(index, $event)"
      />
      <div class="flex flex-wrap items-center gap-2">
        <DropdownMenu v-if="unitEditable">
          <DropdownMenuTrigger as-child>
            <button
              type="button"
              data-testid="series-unit-menu"
              class="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-input bg-background ps-2.5 pe-1.5 text-sm text-foreground outline-none transition-shadow focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              :disabled="disabled"
              :aria-label="unitButtonLabel(membership)"
              :title="t('book.detail.seriesMembership.kindLabel')"
            >
              {{ unitLabel(membership) }}
              <ChevronDown class="size-3.5 text-muted-foreground" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" class="w-44" :aria-describedby="unitHintId(index)">
            <DropdownMenuRadioGroup :model-value="kindOf(membership)" @update:model-value="updateUnit(index, $event)">
              <DropdownMenuRadioItem
                v-for="option in unitOptions"
                :key="option.value"
                :value="option.value"
                class="justify-between pl-2 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground"
              >
                <!-- The check is drawn at the end, so the built-in start indicator gets an empty node instead of its dot. -->
                <template #indicator-icon><span /></template>
                {{ option.label }}
                <Check v-if="isUnitSelected(membership, option.value)" class="size-3.5" aria-hidden="true" />
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <p :id="unitHintId(index)" class="mx-1 mt-1 border-t border-border px-1 pt-1.5 pb-0.5 text-[11px] leading-snug text-muted-foreground">
              {{ t('book.detail.seriesMembership.kindNoneHint') }}
            </p>
          </DropdownMenuContent>
        </DropdownMenu>
        <input
          v-if="showsVolumeIndex(membership)"
          data-testid="series-volume-index"
          :value="membership.volumeIndex ?? ''"
          type="text"
          inputmode="decimal"
          :maxlength="SERIES_INDEX_MAX_LENGTH"
          class="h-8 min-w-14 max-w-16 flex-1 rounded-lg border border-input bg-background px-2 text-sm outline-none transition-shadow focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          :class="isSeriesIndexInvalid(membership.volumeIndex) ? 'border-destructive' : ''"
          :disabled="disabled"
          :placeholder="t('book.detail.seriesMembership.volumeIndexPlaceholder')"
          :aria-label="t('book.detail.seriesMembership.volumeIndexLabel')"
          :aria-describedby="volumeIndexHintId(index)"
          :aria-invalid="isSeriesIndexInvalid(membership.volumeIndex)"
          :title="t('book.detail.seriesMembership.volumeIndexHint')"
          @input="updateVolumeIndex(index, $event)"
        />
        <span v-if="showsVolumeIndex(membership)" :id="volumeIndexHintId(index)" class="sr-only">
          {{ t('book.detail.seriesMembership.volumeIndexHint') }}
        </span>
        <input
          :value="seriesIndexText(index, membership)"
          type="text"
          :inputmode="holdsDoubleNumber(index, membership) ? 'text' : 'decimal'"
          :maxlength="SERIES_INDEX_MAX_LENGTH"
          class="h-8 min-w-14 max-w-16 flex-1 rounded-lg border border-input bg-background px-2 text-sm outline-none transition-shadow focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          :class="isSeriesIndexInvalid(membership.seriesIndex) ? 'border-destructive' : ''"
          :disabled="disabled"
          placeholder="#"
          :aria-label="t('book.detail.seriesMembership.seriesIndexLabel')"
          :aria-invalid="isSeriesIndexInvalid(membership.seriesIndex)"
          @input="updateSeriesIndex(index, $event)"
        />
        <input
          v-if="!isMagazine(membership)"
          :value="membership.expectedBookCount ?? ''"
          type="number"
          step="1"
          min="1"
          class="h-8 min-w-14 max-w-16 flex-1 rounded-lg border border-input bg-background px-2 text-sm outline-none transition-shadow focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="disabled"
          :placeholder="t('book.detail.seriesMembership.totalPlaceholder')"
          :aria-label="t('book.detail.seriesMembership.totalLabel')"
          :title="t('book.detail.seriesMembership.totalHint')"
          @input="updateExpectedBookCount(index, $event)"
        />
        <div class="flex items-center gap-1">
          <button
            v-if="visibleMemberships.length > 1"
            type="button"
            class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            :disabled="disabled || index === 0"
            :title="t('book.detail.seriesMembership.moveUp')"
            @click="moveMembership(index, -1)"
          >
            <ArrowUp class="size-3.5" />
          </button>
          <button
            v-if="visibleMemberships.length > 1"
            type="button"
            class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
            :disabled="disabled || modelValue.length < 2 || index === visibleMemberships.length - 1"
            :title="t('book.detail.seriesMembership.moveDown')"
            @click="moveMembership(index, 1)"
          >
            <ArrowDown class="size-3.5" />
          </button>
          <button
            type="button"
            class="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
            :disabled="disabled || modelValue.length === 0"
            :title="t('book.detail.seriesMembership.removeSeries')"
            @click="removeMembership(index)"
          >
            <Trash2 class="size-3.5" />
          </button>
        </div>
      </div>
      <p v-if="isSeriesIndexInvalid(membership.seriesIndex)" class="w-full ps-10 text-xs text-destructive" role="alert">
        {{ t('book.detail.seriesMembership.invalidSeriesIndex') }}
      </p>
      <p
        v-if="showsVolumeIndex(membership) && isSeriesIndexInvalid(membership.volumeIndex)"
        class="w-full ps-10 text-xs text-destructive"
        role="alert"
      >
        {{ t('book.detail.seriesMembership.invalidVolumeIndex') }}
      </p>
    </div>
  </div>
</template>
