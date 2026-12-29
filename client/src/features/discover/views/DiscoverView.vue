<script setup lang="ts">
import { computed, nextTick, onActivated, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { Compass, LoaderCircle } from '@lucide/vue'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { useKeptPage } from '@/composables/useKeptPage'
import { useRouteTab } from '@/composables/useRouteTab'
import { formatCompactNumber, formatNumber } from '@/i18n/formatters'
import { refreshDiscoveryStatus, useDiscoverySources, useDiscoveryStatus } from '../composables/useDiscovery'
import { useDiscoveryMarks } from '../composables/useDiscoveryMarks'
import { parseSeedChoice, seedPath } from '../lib/seeds'
import DiscoverComingSoon from '../components/page/DiscoverComingSoon.vue'
import DiscoverForYou from '../components/page/DiscoverForYou.vue'
import DiscoverHidden from '../components/page/DiscoverHidden.vue'
import DiscoverSaved from '../components/page/DiscoverSaved.vue'

type DiscoverTab = 'for-you' | 'saved' | 'soon' | 'hidden'

const { t } = useI18n()
const route = useRoute()
const status = useDiscoveryStatus()
const sources = useDiscoverySources()
const enabled = computed(() => status.value?.enabled === true)
/**
 * Release dates come from Audible alone, so the tab is there only while Audible is on. Until the
 * status arrives every tab counts, so a link to one is not lost while the page loads.
 */
const tabs = computed<DiscoverTab[]>(() =>
  !status.value || sources.value.includes('audible') ? ['for-you', 'saved', 'soon', 'hidden'] : ['for-you', 'saved', 'hidden'],
)
const { activeTab, selectTab } = useRouteTab<DiscoverTab>({
  routeName: 'discover',
  normalize: (value) => (typeof value === 'string' ? (value as DiscoverTab) : 'for-you'),
  availableTabs: tabs,
  fallback: 'for-you',
})
/** The page is kept while the reader looks at a request, so only its own address may change what it lists. */
const query = shallowRef(route.query)
watch(
  () => route.query,
  (next) => {
    if (route.name === 'discover') query.value = next
  },
)
const { visit } = useKeptPage()
watch(visit, refreshDiscoveryStatus)
const choice = computed(() => parseSeedChoice(query.value))
const choiceKey = computed(() => seedPath(choice.value))

/**
 * Only Saved has a number: it is a list the reader made, with a total. For you and Coming soon load
 * in batches, so theirs would only say how much has loaded.
 */
const { savedCount, loadSavedCount } = useDiscoveryMarks()
function countSaved() {
  if (enabled.value) void loadSavedCount()
}
watch(enabled, countSaved, { immediate: true })
/** Opening the list reads it afresh, and a kept page may have missed a save or an arrival elsewhere. */
watch(activeTab, (tab) => {
  if (tab === 'saved') countSaved()
})
let opened = false
onActivated(() => {
  if (opened) countSaved()
  opened = true
})

/** Arrow keys move along the tabs, as a tablist does everywhere else. */
async function moveTab(event: KeyboardEvent) {
  const step = { ArrowRight: 1, ArrowLeft: -1, Home: -Infinity, End: Infinity }[event.key]
  if (step === undefined) return
  event.preventDefault()
  const list = tabs.value
  const rtl = getComputedStyle(event.currentTarget as Element).direction === 'rtl'
  const index = list.indexOf(activeTab.value)
  const next = Number.isFinite(step) ? list[(index + (rtl ? -step : step) + list.length) % list.length] : step < 0 ? list[0] : list.at(-1)
  if (!next) return
  selectTab(next)
  await nextTick()
  document.getElementById(`discover-tab-${next}`)?.focus()
}
function choose(tab: DiscoverTab) {
  selectTab(tab)
}
</script>

<template>
  <div class="mx-auto flex w-full max-w-420 flex-col pt-2 pb-4">
    <PageTitleRow class="mb-4" :icon="Compass" :title="t('discover.page.title')">
      <template #facts>
        <span class="truncate max-md:hidden">{{ t('discover.page.tagline') }}</span>
      </template>
    </PageTitleRow>

    <p v-if="!status" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="size-4 motion-safe:animate-spin" aria-hidden="true" />{{ t('discover.page.loadingList') }}
    </p>
    <div v-else-if="!enabled" class="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
      {{ t('discover.page.off') }}
    </div>
    <template v-else>
      <div role="tablist" :aria-label="t('discover.page.title')" class="mb-4 flex gap-1 overflow-x-auto border-b border-border" @keydown="moveTab">
        <button
          v-for="tab in tabs"
          :id="`discover-tab-${tab}`"
          :key="tab"
          type="button"
          role="tab"
          :aria-selected="activeTab === tab"
          :aria-controls="`discover-panel-${tab}`"
          :tabindex="activeTab === tab ? 0 : -1"
          class="-mb-px inline-flex shrink-0 items-center border-b-2 px-3 py-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none max-sm:px-2.5"
          :class="activeTab === tab ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'"
          @click="choose(tab)"
        >
          {{ t(`discover.page.tabs.${tab}`) }}
          <template v-if="tab === 'saved' && savedCount">
            <span
              class="ms-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 text-xs font-semibold text-primary tabular-nums"
              aria-hidden="true"
              data-testid="discover-saved-count"
            >
              {{ formatCompactNumber(savedCount) }}
            </span>
            <span class="sr-only">{{ formatNumber(savedCount) }}</span>
          </template>
        </button>
      </div>

      <section :id="`discover-panel-${activeTab}`" :key="visit" role="tabpanel" :aria-labelledby="`discover-tab-${activeTab}`">
        <DiscoverForYou v-if="activeTab === 'for-you'" :key="choiceKey" :choice="choice" />
        <DiscoverSaved v-else-if="activeTab === 'saved'" />
        <DiscoverComingSoon v-else-if="activeTab === 'soon'" />
        <DiscoverHidden v-else />
      </section>
    </template>
  </div>
</template>
