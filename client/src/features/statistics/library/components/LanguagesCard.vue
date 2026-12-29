<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Languages } from '@lucide/vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useHoverTip } from '../../shared/composables/useHoverTip'
import { useStatisticsColors, withAlpha } from '../../shared/composables/useStatisticsColors'
import { formatCount, formatShare, formatShareFloor } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { languageDisplayName } from '../lib/languages'
import { lensLink } from '../lib/links'
import StatsBar from './StatsBar.vue'
import StatsLink from './StatsLink.vue'
import StatsRow from './StatsRow.vue'

const HUE = 202
const SHOWN = 8

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('languages')
const colors = useStatisticsColors()
const tip = useHoverTip()

const total = computed(() => data.value?.totalBooks ?? 0)
const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.languages.length ?? 0) > 0)

const languages = computed(() => {
  const c = colors.value
  const base = c.hue(HUE)
  return (data.value?.languages ?? []).slice(0, SHOWN).map((language, index) => ({
    key: language.key,
    name: languageDisplayName(language),
    books: language.books,
    color: withAlpha(base, Math.max(0.35, 1 - index * 0.22)),
    to: lensLink({ kind: 'language', key: language.key }, libraryIds.value),
  }))
})
const max = computed(() => languages.value[0]?.books ?? 0)

/** The ribbon: the listed languages, then the rest and the books with no language, so it spans the library. */
const ribbon = computed(() => {
  const d = data.value
  if (!d) return []
  const c = colors.value
  const shown = languages.value.reduce((sum, language) => sum + language.books, 0)
  const rest = Math.max(0, d.totalBooks - d.noLanguageCount - shown)
  const parts = languages.value.map((language) => ({ name: language.name, books: language.books, color: language.color }))
  if (rest > 0) parts.push({ name: t('statistics.library.languages.otherLanguages'), books: rest, color: withAlpha(c.mutedForeground, 0.28) })
  if (d.noLanguageCount > 0)
    parts.push({ name: t('statistics.library.languages.noLanguageName'), books: d.noLanguageCount, color: withAlpha(c.mutedForeground, 0.45) })
  return parts
})

const noneLink = computed(() => lensLink({ kind: 'language', key: null }, libraryIds.value))

function showPart(event: MouseEvent, name: string, books: number) {
  tip.show(event, { title: name, lines: [{ text: t('statistics.library.books', { count: books }), detail: formatShareFloor(books, total.value) }] })
}

function moveTip(event: MouseEvent) {
  tip.move(event)
}

function hideTip() {
  tip.hide()
}
</script>

<template>
  <StatisticsCard :title="t('statistics.library.languages.title')" :icon="Languages" :hue="HUE" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Languages"
      :title="t('statistics.library.languages.empty.title')"
      :text="t('statistics.library.languages.empty.text')"
    />
    <template v-else-if="data">
      <div class="mb-3 flex h-[18px] gap-0.5 overflow-hidden rounded-md" aria-hidden="true">
        <i
          v-for="part in ribbon"
          :key="part.name"
          class="block min-w-[3px]"
          :style="{ flex: `${part.books} 1 0`, background: part.color }"
          @mouseenter="showPart($event, part.name, part.books)"
          @mousemove="moveTip"
          @mouseleave="hideTip"
        />
      </div>
      <ul class="m-0 grid list-none gap-0.5 p-0">
        <li v-for="language in languages" :key="language.key">
          <StatsRow
            :to="language.to"
            class="grid-cols-[minmax(0,150px)_minmax(0,1fr)_84px_14px] max-md:grid-cols-[minmax(0,110px)_minmax(0,1fr)_80px_14px]"
          >
            <span class="flex min-w-0 items-center gap-[7px]"
              ><i class="size-2.5 shrink-0 rounded-[3px]" :style="{ background: language.color }" aria-hidden="true" /><span class="truncate">{{
                language.name
              }}</span></span
            >
            <StatsBar :value="language.books" :max="max" :color="colors.hue(HUE)" />
            <span class="text-muted-foreground text-end whitespace-nowrap tabular-nums"
              ><b class="text-foreground font-semibold">{{ formatCount(language.books) }}</b> · {{ formatShareFloor(language.books, total) }}</span
            >
          </StatsRow>
        </li>
      </ul>
      <div class="text-muted-foreground mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 pt-3 text-xs">
        <StatsLink v-if="data.noLanguageCount > 0" :to="noneLink">{{
          t('statistics.library.languages.noLanguage', { count: data.noLanguageCount })
        }}</StatsLink>
        <span>{{ t('statistics.library.languages.folded', { spellings: data.spellingCount, languages: data.languageTotal }) }}</span>
      </div>
    </template>

    <template #insight>
      <template v-if="!hasData || !languages[0]">{{ t('statistics.library.languages.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="
          data && data.languageTotal > 1 ? 'statistics.library.languages.insight.leadWithOthers' : 'statistics.library.languages.insight.lead'
        "
        tag="span"
        scope="global"
      >
        <template #language
          ><b>{{ languages[0].name }}</b></template
        >
        <template #share>{{ formatShare(languages[0].books, total) }}</template>
        <template #others>{{ t('statistics.library.languages.others', { count: (data?.languageTotal ?? 1) - 1 }) }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
