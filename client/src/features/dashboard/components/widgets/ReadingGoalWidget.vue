<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useElementSize } from '@vueuse/core'
import { Check, Pencil } from '@lucide/vue'

import { formatNumber } from '@/i18n/formatters'
import { fetchReadingGoal } from '../../api/dashboard-widget.api'
import { useDashboardWidgets } from '../../composables/useDashboardWidgets'
import { useGoalEditor } from '../../composables/useGoalEditor'
import { useWidgetData } from '../../composables/useWidgetData'
import { WALL_ROW_GAP, coverWall } from '../../lib/cover-wall'
import { WIDGET_ACTION, WIDGET_MAIN_ACTION } from '../../lib/widget-actions'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const DEFAULT_GOAL = 12
const LARGEST_GOAL = 999
/** The room for covers in the narrowest card, until the card has been measured. */
const NARROW_WALL = 230

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchReadingGoal)
const { readingGoal, saveReadingGoal } = useDashboardWidgets()
const { requests } = useGoalEditor()

const editing = ref(false)
const saving = ref(false)
const goalInput = ref('')
const inputEl = ref<HTMLInputElement | null>(null)

const year = computed(() => data.value?.year ?? new Date().getFullYear())
const completed = computed(() => data.value?.completedBooks ?? 0)
const goal = computed(() => data.value?.goalBooks || null)
const isMet = computed(() => goal.value !== null && completed.value >= goal.value)
const goalText = computed(() => {
  if (goal.value === null) return ''
  if (isMet.value) return t('dashboard.widgets.readingGoal.goalMet', { goal: formatNumber(goal.value) })
  const left = goal.value - completed.value
  return t('dashboard.widgets.readingGoal.toGo', { count: left, goal: formatNumber(goal.value) }, left)
})
const projection = computed(() => {
  const projected = data.value?.projectedBooks ?? 0
  return projected > completed.value ? t('dashboard.widgets.readingGoal.byNewYear', { count: formatNumber(projected) }) : ''
})

const wallEl = ref<HTMLElement | null>(null)
const { width: wallWidth } = useElementSize(wallEl)
const wall = computed(() => {
  const isBare = goal.value === null && completed.value === 0
  return coverWall(isBare ? null : Math.max(goal.value ?? DEFAULT_GOAL, completed.value), wallWidth.value || NARROW_WALL)
})
const finishedBooks = computed(() => (data.value?.finishedBooks ?? []).slice(0, wall.value.places))
const emptyPlaces = computed(() => {
  const left = goal.value === null && completed.value === 0 ? wall.value.places : (goal.value ?? DEFAULT_GOAL) - completed.value
  return Math.max(0, Math.min(wall.value.places - finishedBooks.value.length, left))
})

/** The reads behind the count, on History for the goal's year. */
const historyRoute = computed(() => ({
  name: 'reading-history',
  query: year.value === new Date().getFullYear() ? {} : { year: String(year.value) },
}))

async function handleStartEditing() {
  goalInput.value = String(readingGoal.value ?? goal.value ?? DEFAULT_GOAL)
  editing.value = true
  await nextTick()
  inputEl.value?.select()
}

watch(requests, async () => {
  await handleStartEditing()
  inputEl.value?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' })
})

async function handleSaveGoal() {
  const parsed = Number.parseInt(goalInput.value, 10)
  if (Number.isNaN(parsed) || parsed < 1 || parsed > LARGEST_GOAL || saving.value) return
  saving.value = true
  try {
    await saveReadingGoal(parsed)
    editing.value = false
    await refresh()
  } finally {
    saving.value = false
  }
}

function handleCancelEdit() {
  editing.value = false
}
</script>

<template>
  <WidgetCard
    type="reading-goal"
    :title="t('dashboard.widgets.readingGoal.yearTitle', { year })"
    :loading="loading && !data"
    :error="error && !data"
    skeleton="covers"
    @retry="refresh"
  >
    <template #side>{{ projection }}</template>

    <div class="flex min-h-0 flex-1 gap-4.5">
      <form v-if="editing" class="flex w-34 shrink-0 flex-col" @submit.prevent="handleSaveGoal" @keydown.esc="handleCancelEdit">
        <label for="dashboard-reading-goal" class="text-[13px] text-muted-foreground">{{ t('dashboard.widgets.readingGoal.booksPerYear') }}</label>
        <input
          id="dashboard-reading-goal"
          ref="inputEl"
          v-model="goalInput"
          type="number"
          inputmode="numeric"
          min="1"
          :max="LARGEST_GOAL"
          required
          class="mt-2 h-11 w-full rounded-[9px] border border-input bg-background px-3 text-xl font-bold tabular-nums text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        />
        <div class="mt-auto flex gap-2">
          <button type="submit" :class="[WIDGET_MAIN_ACTION, 'flex-1 px-2 disabled:opacity-60']" :disabled="saving">{{ t('common.save') }}</button>
          <button type="button" :class="[WIDGET_ACTION, 'flex-1 px-2']" :disabled="saving" @click="handleCancelEdit">{{ t('common.cancel') }}</button>
        </div>
      </form>

      <div v-else class="flex shrink-0 flex-col">
        <p class="text-[50px] leading-[0.92] font-[750] tracking-[-0.045em] text-foreground">{{ formatNumber(completed) }}</p>
        <p class="mt-2 text-[13px] text-muted-foreground">{{ t('dashboard.widgets.readingGoal.booksFinished', { count: completed }, completed) }}</p>
        <button v-if="goal === null" type="button" :class="[WIDGET_MAIN_ACTION, 'mt-auto']" @click="handleStartEditing">
          {{ t('dashboard.widgets.readingGoal.setGoal') }}
        </button>
        <button
          v-else
          type="button"
          :title="t('dashboard.widgets.readingGoal.editGoal')"
          class="group/goal -mx-1 mt-auto flex items-center gap-1 rounded-sm px-1 text-[13px] font-semibold whitespace-nowrap text-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          @click="handleStartEditing"
        >
          <Check v-if="isMet" :size="13" class="text-primary" aria-hidden="true" />
          {{ goalText }}
          <span class="sr-only">{{ t('dashboard.widgets.readingGoal.editGoal') }}</span>
          <Pencil
            :size="12"
            class="opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-visible/goal:opacity-100 pointer-coarse:opacity-100"
            aria-hidden="true"
          />
        </button>
      </div>

      <RouterLink
        :to="historyRoute"
        :aria-label="t('dashboard.widgets.readingGoal.history', { year })"
        class="h-39 min-w-0 flex-1 overflow-hidden rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span
          ref="wallEl"
          class="grid content-start justify-end"
          :style="{
            gridTemplateColumns: `repeat(${wall.columns}, ${wall.width}px)`,
            gridAutoRows: `${wall.height}px`,
            gap: `${WALL_ROW_GAP}px ${wall.gap}px`,
          }"
        >
          <WidgetCover v-for="book in finishedBooks" :key="book.bookId" :book="book" mini class="h-full w-full rounded-[2.5px]" />
          <span
            v-for="place in emptyPlaces"
            :key="`empty-${place}`"
            class="rounded-[2.5px] border border-dashed border-muted-foreground/60"
            aria-hidden="true"
          />
        </span>
      </RouterLink>
    </div>
  </WidgetCard>
</template>
