<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDebounceFn, useElementSize } from '@vueuse/core'
import { defaultRangeExtractor, type Range, useVirtualizer } from '@tanstack/vue-virtual'
import type { IssueDatesModel } from '../../composables/useIssueDates'
import { useSelectAll } from '../../composables/useSelectAll'
import IssueDatesCheck from './IssueDatesCheck.vue'
import IssueDatesListRow from './IssueDatesListRow.vue'
import IssueDatesRow, { type IssueDatesColumn } from './IssueDatesRow.vue'

const props = defineProps<{ model: IssueDatesModel; stacked: boolean; selecting: boolean }>()
const emit = defineEmits<{ open: [index: number] }>()
const { t } = useI18n()
const { total, version, scope } = props.model

const ROW_HEIGHT = 46
const STACKED_ROW_HEIGHT = 62
const HEADER_HEIGHT = 34
/** Rows a fast scroll passes are not worth a request. */
const SETTLE_MS = 80
const COLUMNS = 'grid grid-cols-[18px_minmax(0,1fr)_186px_84px_206px_56px] items-center gap-x-3.5 px-[18px]'

const scroller = ref<HTMLElement | null>(null)
/** The row with the cursor stays in the page however far the list is scrolled, so nothing typed or focused is lost. */
const held = ref<number | null>(null)

const virtualizer = useVirtualizer(
  computed(() => {
    const size = props.stacked ? STACKED_ROW_HEIGHT : ROW_HEIGHT
    const margin = props.stacked ? 0 : HEADER_HEIGHT
    const pinned = held.value
    return {
      count: total.value,
      getScrollElement: () => scroller.value,
      estimateSize: () => size,
      scrollMargin: margin,
      scrollPaddingStart: margin,
      overscan: 10,
      rangeExtractor: (range: Range) => {
        const shown = defaultRangeExtractor(range)
        return pinned === null || pinned >= range.count || shown.includes(pinned) ? shown : [...shown, pinned].sort((a, b) => a - b)
      },
    }
  }),
)
const { height: scrollerHeight } = useElementSize(scroller)
const items = computed(() => virtualizer.value.getVirtualItems())
const lines = computed(() => {
  void version.value
  return items.value.map((item) => ({ item, row: props.model.rowAt(item.index) }))
})
const height = computed(() => `${virtualizer.value.getTotalSize()}px`)
const inView = computed(() => {
  const shown = items.value.filter((item) => item.index !== held.value || items.value.length === 1)
  return { from: shown[0]?.index ?? 0, to: shown.at(-1)?.index ?? 0 }
})
const { state: allState, label: allLabel } = useSelectAll(props.model)

const load = useDebounceFn(() => {
  if (total.value > 0) void props.model.ensure(inView.value.from, Math.min(inView.value.to, total.value - 1))
}, SETTLE_MS)

watch([inView, version], load, { immediate: true })
watch(scope, () => {
  held.value = null
  scroller.value?.scrollTo?.({ top: 0 })
})
watch(
  () => props.stacked,
  () => virtualizer.value.measure(),
)

/** A keyboard on the screen takes the lower half of the list, with the field that asked for it. */
watch(scrollerHeight, (now, before) => {
  if (held.value !== null && now < before) virtualizer.value.scrollToIndex(held.value)
})

function rowStyle(start: number, size: number) {
  return { height: `${size}px`, transform: `translateY(${start - (props.stacked ? 0 : HEADER_HEIGHT)}px)` }
}

function hold(index: number) {
  held.value = index
}

/** Puts the cursor into a field of any row, loading and drawing the row first when it is far away. */
async function focusField(index: number, column: IssueDatesColumn) {
  if (index < 0 || index >= total.value) return
  if (!props.model.rowAt(index)) await props.model.ensure(index, index)
  held.value = index
  virtualizer.value.scrollToIndex(index)
  await nextTick()
  const input = scroller.value?.querySelector<HTMLInputElement>(`[data-index="${index}"] [data-column="${column}"] input`)
  input?.focus({ preventScroll: true })
  input?.select()
}

/** Brings a row into view, such as the one whose editor was just closed. */
function showRow(index: number) {
  virtualizer.value.scrollToIndex(index)
}

function handleToggleAll() {
  props.model.toggleAll()
}

function handleOpen(index: number) {
  emit('open', index)
}

onBeforeUnmount(() => {
  held.value = null
})

defineExpose({ focusField, showRow, load })
</script>

<template>
  <div
    ref="scroller"
    class="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
    :class="stacked ? 'border-t border-border' : 'scroll-pt-[34px]'"
    data-testid="issue-dates-rows"
  >
    <ul v-if="stacked" class="relative" :style="{ height }" :aria-label="t('magazines.dates.title')">
      <li
        v-for="{ item, row } in lines"
        :key="`${scope}:${item.index}`"
        class="absolute inset-x-0 top-0 border-b border-border"
        :style="rowStyle(item.start, item.size)"
        :aria-setsize="total"
        :aria-posinset="item.index + 1"
      >
        <IssueDatesListRow v-if="row" :row="row" :index="item.index" :model="model" :selecting="selecting" @open="handleOpen" />
        <span v-else class="flex h-full items-center gap-[11px] px-4" aria-hidden="true">
          <span class="h-[43px] w-[30px] rounded-[3px] bg-muted" /><span class="h-3 w-2/5 rounded bg-muted" />
        </span>
      </li>
    </ul>

    <div v-else role="table" :aria-label="t('magazines.dates.title')" :aria-rowcount="total + 1" :aria-busy="lines.some((line) => !line.row)">
      <div role="rowgroup" class="sticky top-0 z-10">
        <div
          role="row"
          aria-rowindex="1"
          class="h-[34px] border-y border-border bg-surface-2 text-xs font-semibold text-muted-foreground"
          :class="COLUMNS"
        >
          <span role="columnheader">
            <IssueDatesCheck :checked="allState" :label="allLabel" :disabled="total === 0" @toggle="handleToggleAll" />
          </span>
          <span role="columnheader" class="truncate">{{ t('magazines.dates.table.file') }}</span>
          <span role="columnheader" class="truncate ps-2.5">{{ t('magazines.dates.table.date') }}</span>
          <span role="columnheader" class="truncate ps-2.5">{{ t('magazines.dates.table.number') }}</span>
          <span role="columnheader" class="truncate ps-2.5">{{ t('magazines.dates.table.label') }}</span>
          <span role="columnheader" class="truncate">{{ t('magazines.dates.table.special') }}</span>
        </div>
      </div>
      <div role="rowgroup" class="relative" :style="{ height }">
        <template v-for="{ item, row } in lines" :key="`${scope}:${item.index}`">
          <IssueDatesRow
            v-if="row"
            role="row"
            :aria-rowindex="item.index + 2"
            :data-index="item.index"
            class="absolute inset-x-0 top-0 border-b border-border text-[13px]"
            :class="COLUMNS"
            :style="rowStyle(item.start, item.size)"
            :row="row"
            :index="item.index"
            :model="model"
            @focus-row="hold"
            @move="focusField"
          />
          <div
            v-else
            aria-hidden="true"
            class="absolute inset-x-0 top-0 border-b border-border"
            :class="COLUMNS"
            :style="rowStyle(item.start, item.size)"
          >
            <span class="size-[17px] rounded-[5px] bg-muted" />
            <span class="flex items-center gap-[11px]"
              ><span class="h-[34px] w-6 rounded-[2px] bg-muted" /><span class="h-3 w-2/5 rounded bg-muted"
            /></span>
            <span class="h-3 w-24 rounded bg-muted" />
          </div>
        </template>
      </div>
    </div>
  </div>
</template>
