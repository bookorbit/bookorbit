<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Loader2 } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { STORY_GUIDE_PREVIOUS_DAYS, type StoryGuideCompare, type StoryGuideFacts, type StoryGuideImportFit } from '@bookorbit/types'

import { Button } from '@/components/ui/button'
import type { StoryGuideImportBusy } from '../../composables/useStoryGuideImport'
import { storyGuideOfferDetail } from '../../lib/story-guide-copy'
import { storyGuideCompareRows } from '../../lib/story-guide-import-view'

/** The guide in use beside the one from a file: every fact in a table, then the same person as each describes them. */
const props = defineProps<{
  compare: StoryGuideCompare
  imported: StoryGuideFacts
  fit: StoryGuideImportFit | undefined
  /** The book got another guide since the last look. */
  moved: boolean
  error: string | null
  busy: StoryGuideImportBusy | null
  /** What leaving it open is called where more than one is asked about. */
  laterLabel?: string
}>()
const emit = defineEmits<{ decide: [use: boolean]; later: [] }>()

const { t } = useI18n()

const SIDES = ['current', 'imported'] as const

const rows = computed(() => storyGuideCompareRows(props.compare, props.imported, props.fit))
const gap = computed(() => (props.fit?.gap ? storyGuideOfferDetail(props.fit) : null))

const chosen = ref(0)
const person = computed(() => props.compare.people[chosen.value] ?? props.compare.people[0] ?? null)
watch(
  () => props.compare,
  () => {
    chosen.value = 0
  },
)

function handlePerson(index: number) {
  chosen.value = index
}

function handleUse() {
  emit('decide', true)
}

function handleKeep() {
  emit('decide', false)
}

function handleLater() {
  emit('later')
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto" data-testid="story-guide-compare">
    <p v-if="moved" role="status" class="border-t border-border px-4 py-2.5 sm:px-[18px]">{{ t('book.detail.storyGuide.compare.moved') }}</p>
    <table class="w-full table-fixed border-collapse">
      <caption class="sr-only">
        {{
          t('book.detail.storyGuide.compare.caption')
        }}
      </caption>
      <colgroup>
        <col class="w-[104px] sm:w-[168px]" />
        <col />
        <col />
      </colgroup>
      <thead>
        <tr>
          <td class="border-t border-border" />
          <th v-for="side in SIDES" :key="side" scope="col" class="guide-head h-10 px-2.5 text-start sm:px-4" :class="`guide-${side}`">
            <span class="guide-name">{{ t(`book.detail.storyGuide.compare.${side}`) }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.id" :data-row="row.id">
          <th
            scope="row"
            class="border-t border-border py-[7px] ps-4 pe-2.5 text-start text-[12.5px] font-normal text-muted-foreground sm:ps-[18px] sm:pe-4"
          >
            {{ row.label }}
          </th>
          <td v-for="side in SIDES" :key="side" class="guide-cell px-2.5 py-[7px] font-medium tabular-nums sm:px-4" :class="`guide-${side}`">
            <span v-if="row[side].models" class="flex flex-wrap gap-[5px]">
              <span
                v-for="model in row[side].models"
                :key="model"
                class="max-w-full rounded-md bg-muted px-[7px] py-[3px] font-mono text-[10.5px] leading-[13px] break-words text-muted-foreground"
                >{{ model }}</span
              >
              <span v-if="row[side].models.length === 0" class="text-muted-foreground">{{ t('book.detail.storyGuide.compare.unknown') }}</span>
            </span>
            <span v-else class="flex flex-wrap items-center gap-x-[9px]">
              <span>{{ row[side].text }}</span>
              <span
                v-if="row[side].ahead"
                class="hidden h-[18px] items-center rounded-full bg-[color-mix(in_oklch,var(--pill-success)_15%,transparent)] px-1.5 text-[11px] font-bold text-[var(--pill-success)] sm:inline-flex"
                aria-hidden="true"
                >{{ row[side].ahead }}</span
              >
              <span v-if="row[side].note" class="font-normal text-muted-foreground">{{ row[side].note }}</span>
            </span>
          </td>
        </tr>
      </tbody>
    </table>
    <p v-if="gap" class="border-t border-border px-4 py-2.5 sm:px-[18px]">{{ gap }}</p>

    <section v-if="person" class="flex flex-col gap-2.5 border-t border-border px-4 pt-3.5 pb-4 sm:px-[18px]">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h3 class="font-bold">{{ t('book.detail.storyGuide.compare.people') }}</h3>
        <div
          role="group"
          :aria-label="t('book.detail.storyGuide.compare.person')"
          class="flex max-w-full flex-wrap gap-0.5 rounded-[9px] border border-border bg-surface-2 p-0.5"
        >
          <button
            v-for="(entry, index) in compare.people"
            :key="index"
            type="button"
            :aria-pressed="entry === person"
            class="h-[34px] max-w-full truncate rounded-[7px] px-2.5 text-[12.5px] font-semibold text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:h-[26px]"
            :class="entry === person ? 'bg-surface-4' : 'hover:bg-surface-3'"
            @click="handlePerson(index)"
          >
            {{ entry.name }}
          </button>
        </div>
      </div>
      <div class="grid gap-[9px] sm:grid-cols-2 sm:gap-3" aria-live="polite">
        <div v-for="side in SIDES" :key="side" class="guide-said rounded-[10px] px-[13px] py-[11px]" :class="`guide-${side}`">
          <span class="guide-name">{{ t(`book.detail.storyGuide.compare.${side}`) }}</span>
          <p class="mt-1.5 leading-[19px]">{{ person[side] }}</p>
        </div>
      </div>
    </section>
    <p v-else class="border-t border-border px-4 py-3 text-[12.5px] text-muted-foreground sm:px-[18px]">
      {{ t('book.detail.storyGuide.compare.noPeople') }}
    </p>
  </div>

  <footer class="flex flex-none flex-wrap items-center gap-x-3.5 gap-y-2.5 border-t border-border px-4 pt-3 pb-4 sm:px-[18px] sm:pb-3">
    <p v-if="error" role="alert" class="min-w-0 flex-[1_1_200px] text-[12.5px] text-destructive">{{ error }}</p>
    <p v-else class="min-w-0 flex-[1_1_200px] text-[12.5px] text-muted-foreground">
      {{ t('book.detail.storyGuide.compare.kept', { count: STORY_GUIDE_PREVIOUS_DAYS }) }}
    </p>
    <div class="flex w-full flex-wrap gap-2 sm:w-auto">
      <Button type="button" variant="ghost" class="h-[42px] flex-auto sm:h-[34px] sm:flex-none" :disabled="busy !== null" @click="handleLater">
        {{ laterLabel ?? t('book.detail.storyGuide.compare.later') }}
      </Button>
      <Button type="button" variant="outline" class="h-[42px] flex-auto sm:h-[34px] sm:flex-none" :disabled="busy !== null" @click="handleKeep">
        <Loader2 v-if="busy === 'keep'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('book.detail.storyGuide.compare.keep') }}
      </Button>
      <Button
        type="button"
        class="h-[42px] flex-auto sm:h-[34px] sm:flex-none"
        :disabled="busy !== null"
        data-testid="story-guide-compare-use"
        @click="handleUse"
      >
        <Loader2 v-if="busy === 'use'" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        {{ t('book.detail.storyGuide.compare.use') }}
      </Button>
    </div>
  </footer>
</template>

<style scoped>
/* Each guide keeps one colour, in the table and beside what it says. */
.guide-current {
  --guide: var(--pill-info);
}

.guide-imported {
  --guide: var(--pill-source-pink);
}

.guide-head,
.guide-cell {
  border-top: 1px solid var(--border);
  border-inline-start: 1px solid var(--border);
}

.guide-head {
  background: color-mix(in oklch, var(--guide) 15%, transparent);
}

.guide-cell {
  background: color-mix(in oklch, var(--guide) 6%, transparent);
}

.guide-said {
  border: 1px solid color-mix(in oklch, var(--guide) 38%, transparent);
  background: color-mix(in oklch, var(--guide) 7%, transparent);
}

.guide-name {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
}

.guide-name::before {
  content: '';
  width: 9px;
  height: 9px;
  border-radius: 3px;
  background: var(--guide);
}
</style>
