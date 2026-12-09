<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Building } from '@lucide/vue'
import StatisticsCard from '../../shared/components/StatisticsCard.vue'
import StatisticsEmpty from '../../shared/components/StatisticsEmpty.vue'
import { useStatisticsColors } from '../../shared/composables/useStatisticsColors'
import { useLibraryStatsQuery } from '../composables/useLibraryStatsQuery'
import { lensLink } from '../lib/links'
import RankedRows from './RankedRows.vue'
import StatsLink from './StatsLink.vue'

const HUE = 30

const { t } = useI18n()
const { data, loading, error } = useLibraryStatsQuery('publishers')
const colors = useStatisticsColors()

const libraryIds = computed(() => data.value?.libraryIds ?? [])
const hasData = computed(() => (data.value?.publishers.length ?? 0) > 0)
const items = computed(() =>
  (data.value?.publishers ?? []).map((publisher) => ({
    key: publisher.name,
    name: publisher.name,
    books: publisher.books,
    to: lensLink({ kind: 'publisher', name: publisher.name }, libraryIds.value),
  })),
)
const lead = computed(() => data.value?.publishers[0] ?? null)
const noneLink = computed(() => lensLink({ kind: 'publisher', name: null }, libraryIds.value))
</script>

<template>
  <StatisticsCard :title="t('statistics.library.publishers.title')" :icon="Building" :hue="HUE" :loading="loading && !data" :error="error && !data">
    <StatisticsEmpty
      v-if="!hasData"
      :icon="Building"
      :title="t('statistics.library.publishers.empty.title')"
      :text="t('statistics.library.publishers.empty.text')"
    />
    <template v-else-if="data">
      <RankedRows :items="items" :color="colors.hue(HUE)" />
      <div class="text-muted-foreground mt-auto pt-3 text-xs">{{ t('statistics.library.publishers.total', { count: data.publisherTotal }) }}</div>
    </template>

    <template #insight>
      <template v-if="!hasData || !lead || !data">{{ t('statistics.library.publishers.insight.empty') }}</template>
      <i18n-t
        v-else
        :keypath="data.noPublisherCount > 0 ? 'statistics.library.publishers.insight.leadWithNone' : 'statistics.library.publishers.insight.lead'"
        tag="span"
        scope="global"
      >
        <template #publisher
          ><b>{{ lead.name }}</b></template
        >
        <template #books>{{ t('statistics.library.books', { count: lead.books }) }}</template>
        <template #none
          ><StatsLink :to="noneLink" inline>{{
            t('statistics.library.publishers.noPublisher', { count: data.noPublisherCount })
          }}</StatsLink></template
        >
      </i18n-t>
    </template>
  </StatisticsCard>
</template>
