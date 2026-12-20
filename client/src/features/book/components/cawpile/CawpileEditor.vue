<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, X } from '@lucide/vue'
import {
  CAWPILE_SCORE_MAX,
  CAWPILE_SCORE_MIN,
  CAWPILE_SLOTS,
  CAWPILE_VARIANTS,
  cawpileScore,
  cawpileStars,
  isCompleteCawpileScores,
} from '@bookorbit/types'
import type { CawpileRating, CawpileScores, CawpileSlot, CawpileVariant, SaveCawpileRequest } from '@bookorbit/types'
import { SheetClose, SheetTitle } from '@/components/ui/sheet'
import { formatNumber } from '@/i18n/formatters'
import { cn } from '@/lib/utils'
import PersonalRatingStars from '../PersonalRatingStars.vue'
import { cawpileScoreColor, cawpileStarsChangedByHand, formatCawpileScore, type CawpileAction } from '../../lib/cawpile'

const props = defineProps<{
  saved: CawpileRating | null
  /** The stars shown now, which may have been set by hand since the scores were saved. */
  stars: number | null
  busy: CawpileAction | null
  layout: 'popover' | 'sheet'
}>()

const emit = defineEmits<{
  save: [request: SaveCawpileRequest]
  remove: []
  match: []
}>()

type Draft = Record<CawpileSlot, number | null>

const SCORE_VALUES = Array.from({ length: CAWPILE_SCORE_MAX - CAWPILE_SCORE_MIN + 1 }, (_, index) => CAWPILE_SCORE_MIN + index)

const { t } = useI18n()
const baseId = useId()
const root = ref<HTMLElement | null>(null)

const variant = ref<CawpileVariant>(props.saved?.variant ?? 'fiction')
const draft = ref<Draft>(Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, props.saved?.scores[slot] ?? null])) as Draft)
const hoveredSlot = ref<CawpileSlot | null>(null)
const focusedSlot = ref<CawpileSlot | null>(null)

const sheet = computed(() => props.layout === 'sheet')
const otherVariant = computed<CawpileVariant>(() => (variant.value === 'fiction' ? 'nonfiction' : 'fiction'))
const done = computed(() => CAWPILE_SLOTS.filter((slot) => draft.value[slot] !== null).length)
const complete = computed<CawpileScores | null>(() => (isCompleteCawpileScores(draft.value) ? draft.value : null))
const score = computed(() => (complete.value ? cawpileScore(complete.value) : null))
const resultStars = computed(() => (score.value === null ? null : cawpileStars(score.value)))
const changedByHand = computed(() => cawpileStarsChangedByHand(props.saved, props.stars))
const activeHint = computed(() => hoveredSlot.value ?? focusedSlot.value)
const anyBusy = computed(() => props.busy !== null)

const rows = computed(() =>
  CAWPILE_SLOTS.map((slot) => {
    const value = draft.value[slot]
    const color = value === null ? null : cawpileScoreColor(value)
    return {
      slot,
      value,
      color,
      letter: slot.toUpperCase(),
      name: t(`cawpile.slots.${variant.value}.${slot}.name`),
      otherName: t(`cawpile.slots.${otherVariant.value}.${slot}.name`),
      nameId: `${baseId}-name-${slot}`,
      hintId: `${baseId}-hint-${slot}`,
    }
  }),
)

/** Every hint of both kinds shares one grid cell, so the line is as tall as the longest one and never jumps. */
const hints = computed(() =>
  CAWPILE_VARIANTS.flatMap((kind) =>
    CAWPILE_SLOTS.map((slot) => ({
      key: `${kind}-${slot}`,
      slot,
      current: kind === variant.value,
      id: kind === variant.value ? `${baseId}-hint-${slot}` : undefined,
      name: t(`cawpile.slots.${kind}.${slot}.name`),
      text: t(`cawpile.slots.${kind}.${slot}.hint`),
    })),
  ),
)

const handNote = computed(() =>
  props.stars === null ? t('cawpile.editor.starsRemovedByHand') : t('cawpile.editor.starsSetByHand', { stars: formatNumber(props.stars) }),
)
const caption = computed(() => (resultStars.value === null ? t('cawpile.editor.scoreAll') : t('cawpile.editor.stars', { count: resultStars.value })))
const scoreLabel = computed(() =>
  score.value === null
    ? t('cawpile.editor.progressLabel', { done: formatNumber(done.value), total: formatNumber(CAWPILE_SLOTS.length) })
    : t('cawpile.chip.scored', { score: formatCawpileScore(score.value) }),
)

const rowsClass = computed(() => (sheet.value ? 'grid' : 'grid grid-cols-[20px_fit-content(10rem)_minmax(0,1fr)_22px] gap-x-2 gap-y-0.5'))
const rowClass = computed(() =>
  sheet.value
    ? 'grid grid-cols-[20px_minmax(0,1fr)_28px] grid-rows-[minmax(20px,auto)_32px] items-center gap-x-2 gap-y-[5px] py-[5px]'
    : 'col-span-full grid h-[34px] grid-cols-subgrid items-center',
)
const actionClass = computed(() =>
  cn(
    'inline-flex items-center justify-center gap-1.5 rounded-[7px] border font-semibold whitespace-nowrap transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
    sheet.value ? 'h-10 px-4 text-[13px]' : 'h-[30px] px-3 text-xs',
  ),
)

function stepClass(value: number | null, step: number) {
  return cn(
    'p-0 font-semibold tabular-nums transition-shadow motion-reduce:transition-none hover:shadow-[inset_0_0_0_1.5px_var(--ring)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
    sheet.value ? 'h-8 rounded-md text-xs' : 'h-[22px] rounded-[4px] text-[10px]',
    value !== null && step <= value ? 'text-background' : 'bg-muted text-muted-foreground',
  )
}

function stepStyle(value: number | null, color: string | null, step: number) {
  return value !== null && color && step <= value ? { backgroundColor: color } : undefined
}

function tint(color: string | null) {
  return color ? { backgroundColor: `color-mix(in oklch, ${color} 24%, transparent)`, color } : undefined
}

function setScore(slot: CawpileSlot, value: number) {
  draft.value = { ...draft.value, [slot]: value }
}

function handleStep(slot: CawpileSlot, value: number) {
  setScore(slot, value)
}

function handleVariant(next: CawpileVariant) {
  variant.value = next
}

/** A row is one radio group: the arrows move and set, Home and End jump to the ends. */
function handleStepKeydown(event: KeyboardEvent) {
  const group = event.currentTarget as HTMLElement
  const slot = group.dataset.slot as CawpileSlot | undefined
  const current = Number((event.target as HTMLElement).dataset.value)
  if (!slot || !current) return
  const forward = getComputedStyle(group).direction === 'rtl' ? -1 : 1
  const next =
    event.key === 'ArrowRight'
      ? current + forward
      : event.key === 'ArrowLeft'
        ? current - forward
        : event.key === 'ArrowDown'
          ? current + 1
          : event.key === 'ArrowUp'
            ? current - 1
            : event.key === 'Home'
              ? CAWPILE_SCORE_MIN
              : event.key === 'End'
                ? CAWPILE_SCORE_MAX
                : null
  if (next === null) return
  event.preventDefault()
  const value = Math.min(CAWPILE_SCORE_MAX, Math.max(CAWPILE_SCORE_MIN, next))
  setScore(slot, value)
  group.querySelector<HTMLElement>(`[data-value="${value}"]`)?.focus()
}

function handleRowEnter(event: PointerEvent) {
  hoveredSlot.value = ((event.currentTarget as HTMLElement).dataset.row as CawpileSlot | undefined) ?? null
}

function handleRowsLeave() {
  hoveredSlot.value = null
}

/** Keyboard focus only: a pointer already shows its row's question by hovering, and opening the editor focuses the first row. */
function handleRowFocusIn(event: FocusEvent) {
  if (!focusIsVisible(event.target)) return
  focusedSlot.value = ((event.currentTarget as HTMLElement).dataset.row as CawpileSlot | undefined) ?? null
}

function focusIsVisible(target: EventTarget | null): boolean {
  try {
    return target instanceof Element && target.matches(':focus-visible')
  } catch {
    return true
  }
}

function handleRowsFocusOut(event: FocusEvent) {
  const rowsElement = event.currentTarget as HTMLElement
  if (!rowsElement.contains(event.relatedTarget as Node | null)) focusedSlot.value = null
}

let actionButton: HTMLElement | null = null

function handleSave(event: MouseEvent) {
  if (!complete.value || anyBusy.value) return
  actionButton = event.currentTarget as HTMLElement
  emit('save', { variant: variant.value, scores: Object.fromEntries(CAWPILE_SLOTS.map((slot) => [slot, complete.value![slot]])) as CawpileScores })
}

function handleRemove(event: MouseEvent) {
  if (anyBusy.value) return
  actionButton = event.currentTarget as HTMLElement
  emit('remove')
}

function handleMatch(event: MouseEvent) {
  if (anyBusy.value) return
  actionButton = event.currentTarget as HTMLElement
  emit('match')
}

/** The first row's current step, so a keyboard user starts scoring straight away. */
function focusFirst() {
  root.value?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus()
}

/**
 * After a write that leaves the editor open. Its button was disabled while it ran, and a match
 * removes the note it sits in, so focus can be left on the page: back to that button, else the first row.
 */
function restoreFocus() {
  if (!root.value || root.value.contains(document.activeElement)) return
  if (actionButton?.isConnected && !actionButton.matches(':disabled')) actionButton.focus()
  else focusFirst()
}

defineExpose({ focusFirst, restoreFocus })
</script>

<template>
  <div
    ref="root"
    class="flex min-h-0 flex-col overflow-y-auto text-[13px] leading-[1.3]"
    :class="sheet ? 'px-4 pt-1 pb-[max(18px,env(safe-area-inset-bottom))]' : 'px-3.5 pt-3.5 pb-3'"
    :aria-busy="anyBusy"
  >
    <div class="flex flex-wrap items-center gap-x-2.5 gap-y-2" :class="sheet ? 'mb-2' : 'mb-2.5'">
      <SheetTitle v-if="sheet" class="min-w-0 flex-1 text-[13px] font-bold">{{ t('cawpile.title') }}</SheetTitle>
      <h2 v-else class="min-w-0 flex-1 text-[13px] font-bold text-foreground">{{ t('cawpile.title') }}</h2>
      <div class="inline-flex rounded-lg border border-border bg-background p-0.5" role="group" :aria-label="t('cawpile.kind.label')">
        <button
          v-for="kind in CAWPILE_VARIANTS"
          :key="kind"
          type="button"
          class="rounded-md font-semibold whitespace-nowrap transition-colors motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          :class="[
            sheet ? 'px-2.5 py-1.5 text-xs' : 'px-2 py-[3px] text-[11px]',
            variant === kind ? 'bg-primary text-primary-foreground' : 'text-foreground hover:bg-muted',
          ]"
          :aria-pressed="variant === kind"
          @click="handleVariant(kind)"
        >
          {{ t(`cawpile.kind.${kind}`) }}
        </button>
      </div>
      <SheetClose
        v-if="sheet"
        class="inline-grid size-8 place-items-center rounded-md text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
        :aria-label="t('common.close')"
      >
        <X :size="18" aria-hidden="true" />
      </SheetClose>
    </div>

    <div :class="rowsClass" @pointerleave="handleRowsLeave" @focusout="handleRowsFocusOut">
      <div v-for="row in rows" :key="row.slot" :class="rowClass" :data-row="row.slot" @pointerenter="handleRowEnter" @focusin="handleRowFocusIn">
        <span
          class="grid size-5 place-items-center rounded-[5px] text-[11px] leading-none font-extrabold"
          :class="row.color ? undefined : 'bg-muted text-muted-foreground'"
          :style="tint(row.color)"
          aria-hidden="true"
          >{{ row.letter }}</span
        >
        <span class="grid text-[12.5px] leading-tight font-semibold text-foreground">
          <span :id="row.nameId" class="col-start-1 row-start-1">{{ row.name }}</span>
          <span v-if="!sheet" class="invisible col-start-1 row-start-1" aria-hidden="true">{{ row.otherName }}</span>
        </span>
        <div
          role="radiogroup"
          class="grid grid-cols-10"
          :class="sheet ? 'col-span-full row-start-2 gap-[3px]' : 'gap-0.5'"
          :aria-labelledby="row.nameId"
          :aria-describedby="row.hintId"
          :data-slot="row.slot"
          @keydown="handleStepKeydown"
        >
          <button
            v-for="step in SCORE_VALUES"
            :key="step"
            type="button"
            role="radio"
            :aria-checked="row.value === step"
            :tabindex="step === (row.value ?? CAWPILE_SCORE_MIN) ? 0 : -1"
            :data-value="step"
            :class="stepClass(row.value, step)"
            :style="stepStyle(row.value, row.color, step)"
            @click="handleStep(row.slot, step)"
          >
            {{ formatNumber(step) }}
          </button>
        </div>
        <span
          class="text-end text-[13px] font-bold tabular-nums"
          :class="[sheet ? 'col-start-3 row-start-1' : undefined, row.color ? undefined : 'text-muted-foreground']"
          :style="row.color ? { color: row.color } : undefined"
          aria-hidden="true"
          >{{ row.value === null ? '·' : formatNumber(row.value) }}</span
        >
      </div>
    </div>

    <div class="mt-2 grid text-[11.5px] leading-[18px] text-muted-foreground" data-cawpile-hint>
      <p class="col-start-1 row-start-1" :class="activeHint ? 'invisible' : undefined">{{ t('cawpile.editor.defaultHint') }}</p>
      <p
        v-for="hint in hints"
        :id="hint.id"
        :key="hint.key"
        class="col-start-1 row-start-1"
        :class="hint.current && activeHint === hint.slot ? undefined : 'invisible'"
        :aria-hidden="hint.current ? undefined : 'true'"
      >
        <span class="font-bold text-foreground">{{ hint.name }}</span> {{ hint.text }}
      </p>
    </div>

    <div
      v-if="changedByHand"
      class="mt-2 flex items-center gap-2 rounded-lg border border-[var(--pill-warning)]/40 bg-[var(--pill-warning)]/15 px-2 py-1.5 text-[11.5px] text-foreground"
      data-cawpile-hand-note
    >
      <span class="min-w-0 flex-1">{{ handNote }}</span>
      <button
        type="button"
        class="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border bg-card px-[9px] text-[11px] font-semibold whitespace-nowrap text-foreground transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="anyBusy"
        @click="handleMatch"
      >
        <Loader2 v-if="busy === 'match'" class="size-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('cawpile.editor.match') }}
      </button>
    </div>

    <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-2.5">
      <p class="sr-only">{{ scoreLabel }}</p>
      <div
        class="text-[27px] leading-none font-extrabold tracking-[-0.02em] tabular-nums"
        :class="score === null ? 'text-muted-foreground' : undefined"
        :style="score === null ? undefined : { color: cawpileScoreColor(score) }"
        aria-hidden="true"
      >
        <template v-if="score === null">{{
          t('cawpile.editor.progress', { done: formatNumber(done), total: formatNumber(CAWPILE_SLOTS.length) })
        }}</template>
        <template v-else
          >{{ formatCawpileScore(score)
          }}<small class="ms-0.5 text-xs font-semibold tracking-normal text-muted-foreground">{{
            t('cawpile.editor.outOf', { max: formatNumber(CAWPILE_SCORE_MAX) })
          }}</small></template
        >
      </div>
      <div class="grid gap-[3px]">
        <span aria-hidden="true"><PersonalRatingStars :rating="resultStars" :size="14" /></span>
        <span class="text-[11px] whitespace-nowrap text-muted-foreground">{{ caption }}</span>
      </div>
      <div class="ms-auto flex gap-1.5">
        <button
          v-if="saved"
          type="button"
          :class="cn(actionClass, 'border-border bg-transparent text-foreground hover:bg-muted')"
          :disabled="anyBusy"
          @click="handleRemove"
        >
          <Loader2 v-if="busy === 'remove'" class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('cawpile.editor.remove') }}
        </button>
        <button
          type="button"
          :class="cn(actionClass, 'border-transparent bg-primary text-primary-foreground enabled:hover:bg-primary/90')"
          :disabled="!complete || anyBusy"
          data-cawpile-save
          @click="handleSave"
        >
          <Loader2 v-if="busy === 'save'" class="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {{ t('common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>
