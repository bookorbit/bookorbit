<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { Compass, LoaderCircle } from '@lucide/vue'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { useRouteTab } from '@/composables/useRouteTab'
import { useDiscoverySources, useDiscoveryStatus } from '../composables/useDiscovery'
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
const choice = computed(() => parseSeedChoice(route.query))
const choiceKey = computed(() => seedPath(choice.value))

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
        </button>
      </div>

      <section :id="`discover-panel-${activeTab}`" role="tabpanel" :aria-labelledby="`discover-tab-${activeTab}`">
        <DiscoverForYou v-if="activeTab === 'for-you'" :key="choiceKey" :choice="choice" />
        <DiscoverSaved v-else-if="activeTab === 'saved'" />
        <DiscoverComingSoon v-else-if="activeTab === 'soon'" />
        <DiscoverHidden v-else />
      </section>
    </template>
  </div>
</template>
