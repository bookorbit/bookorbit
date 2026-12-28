<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { NAME_FILTERS, type NameCounts, type NameFilter } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { STATE_DOTS } from '../lib/states'

const props = defineProps<{ filter: NameFilter; counts: NameCounts | null; phone?: boolean }>()
const emit = defineEmits<{ pick: [filter: NameFilter] }>()

const { t } = useI18n()

const chips = computed(() =>
  NAME_FILTERS.map((filter) => ({
    filter,
    label: t(`tools.names.filters.${filter}`),
    dot: filter === 'all' ? null : STATE_DOTS[filter],
    count: props.counts ? formatNumber(props.counts[filter]) : '',
  })),
)

const row = ref<HTMLElement | null>(null)

/** The row scrolls on a phone, and the filter in use should not be the one out of sight. */
async function showPicked() {
  await nextTick()
  const list = row.value
  const chip = list?.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!list || !chip || list.scrollWidth <= list.clientWidth) return
  const outer = list.getBoundingClientRect()
  const inner = chip.getBoundingClientRect()
  list.scrollLeft += inner.left + inner.width / 2 - (outer.left + outer.width / 2)
}
onMounted(showPicked)
watch([() => props.filter, () => props.counts === null], showPicked)

function handlePick(filter: NameFilter) {
  if (filter !== props.filter) emit('pick', filter)
}
</script>

<template>
  <div
    ref="row"
    role="group"
    :aria-label="t('tools.names.show')"
    class="flex gap-1.5"
    :class="phone ? 'scrollbar-none overflow-x-auto' : 'flex-wrap'"
  >
    <button
      v-for="chip in chips"
      :key="chip.filter"
      type="button"
      :aria-pressed="chip.filter === filter"
      class="inline-flex shrink-0 items-center gap-1.5 rounded-full border text-[13px] font-medium whitespace-nowrap text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      :class="[phone ? 'h-9 px-3' : 'h-[30px] px-2.5', chip.filter === filter ? 'border-primary/55 bg-primary/10' : 'border-border hover:bg-accent']"
      @click="handlePick(chip.filter)"
    >
      <span v-if="chip.dot" class="size-[7px] shrink-0 rounded-full" :class="chip.dot" aria-hidden="true"></span>
      {{ chip.label }}
      <span class="text-xs tabular-nums text-muted-foreground">{{ chip.count }}</span>
    </button>
  </div>
</template>
