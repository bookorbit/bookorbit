<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { UserRound } from '@lucide/vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors } from '../../shared/composables/useStatisticsColors'
import { formatCount } from '../../shared/lib/format'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { authorLink } from '../lib/links'
import RankedRows from './RankedRows.vue'

const HUE = 270

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('authors')
const colors = useStatisticsColors()

const hasData = computed(() => (data.value?.authors.length ?? 0) > 0)
const items = computed(() =>
  (data.value?.authors ?? []).map((author) => ({
    key: author.id,
    name: author.name,
    books: author.books,
    to: authorLink(author.id, data.value?.libraryIds ?? []),
  })),
)
const lead = computed(() => data.value?.authors[0] ?? null)
</script>

<template>
  <StatisticsCard :title="t('statistics.library.authors.title')" :icon="UserRound" :hue="HUE" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="UserRound"
      :title="t('statistics.library.authors.empty.title')"
      :text="t('statistics.library.authors.empty.text')"
    />
    <RankedRows v-else :items="items" :color="colors.hue(HUE)" />

    <template #insight>
      <template v-if="!hasData || !lead || !data">{{ t('statistics.library.authors.insight.empty') }}</template>
      <i18n-t v-else keypath="statistics.library.authors.insight.lead" tag="span" scope="global">
        <template #author
          ><b>{{ lead.name }}</b></template
        >
        <template #books>{{ t('statistics.library.books', { count: lead.books }) }}</template>
        <template #single>{{
          t('statistics.library.authors.single', { count: formatCount(data.singleBookAuthors), total: data.authorTotal })
        }}</template>
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
