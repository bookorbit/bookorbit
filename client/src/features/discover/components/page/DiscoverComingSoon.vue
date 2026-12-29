<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { LoaderCircle, Plus } from '@lucide/vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatDate } from '@/i18n/formatters'
import { useDiscovery } from '../../composables/useDiscovery'
import { useDiscoveryMessage } from '../../composables/useDiscoveryMessage'
import { useCanRequestFromDiscovery, useDiscoveryRequests } from '../../composables/useDiscoveryRequests'
import { sourceLabelKey } from '../../lib/sources'
import DiscoveryDetailsSheet from '../DiscoveryDetailsSheet.vue'
import DiscoveryGrid from '../DiscoveryGrid.vue'

/** New and upcoming books by the authors a reader rated highly or finished. Only Audible lists release dates. */
const { t } = useI18n()
const sourceNames = computed(() => t(sourceLabelKey('audible')))
const { suggestions, dismiss, asking, loading, outcome, partial, cursor, cooling, restored, start, confirm, cancel, more, resume } = useDiscovery(
  'releases',
  {
    capped: false,
  },
)
const canRequest = useCanRequestFromDiscovery()
const { requested, requestsFor, markRequested } = useDiscoveryRequests(suggestions, canRequest)
const status = useDiscoveryMessage({ loading, cooling, partial, suggestions, outcome }, sourceNames)
const message = computed(() => (outcome.value === 'noMatch' && !suggestions.value.length ? t('discover.page.soonNoAuthors') : status.value))
const selected = shallowRef<DiscoverSuggestion | null>(null)
const showIntro = computed(() => !loading.value && !outcome.value && !asking.value)

function localKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const today = localKey(new Date())
const dateOf = (item: DiscoverSuggestion) => item.releaseDate ?? ''
// Each "More" adds a page in its own order, so the rows are sorted again here: soonest first, then newest first.
const upcoming = computed(() => suggestions.value.filter((item) => dateOf(item) > today).sort((a, b) => dateOf(a).localeCompare(dateOf(b))))
const recent = computed(() => suggestions.value.filter((item) => dateOf(item) <= today).sort((a, b) => dateOf(b).localeCompare(dateOf(a))))

onMounted(() => {
  if (!restored) resume()
})

function releaseLabel(item: DiscoverSuggestion) {
  const [year, month, day] = (item.releaseDate ?? '').split('-').map(Number)
  if (!year || !month || !day) return undefined
  const date = new Date(year, month - 1, day)
  const sameYear = year === new Date().getFullYear()
  return formatDate(date, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) })
}
function showDetails(item: DiscoverSuggestion) {
  selected.value = item
}
function closeDetails() {
  selected.value = null
}
function hide(item: DiscoverSuggestion) {
  void dismiss(item)
}
function showMore() {
  void more()
}
function retry() {
  if (cursor.value) void more()
  else start()
}
</script>

<template>
  <div class="space-y-6">
    <div v-if="showIntro" class="space-y-3 rounded-xl border border-border bg-card/40 p-4">
      <p class="text-sm text-muted-foreground">{{ t('discover.page.soonIntro') }}</p>
      <Button size="sm" @click="start">{{ t('discover.page.soonShow') }}</Button>
    </div>

    <p v-if="message" role="status" :class="loading ? 'sr-only' : 'text-sm text-muted-foreground'">{{ message }}</p>
    <div v-if="loading && !suggestions.length" class="flex items-center gap-2 text-sm text-muted-foreground" aria-hidden="true">
      <LoaderCircle class="size-4 motion-safe:animate-spin" />{{ t('discover.loading') }}
    </div>

    <section v-if="upcoming.length" class="space-y-1" aria-labelledby="discover-soon-upcoming">
      <h2 id="discover-soon-upcoming" class="text-base font-semibold">{{ t('discover.page.comingSoon') }}</h2>
      <DiscoveryGrid :items="upcoming" :requested="requested" :label-for="releaseLabel" @select="showDetails" @dismiss="hide" />
    </section>
    <section v-if="recent.length" class="space-y-1" aria-labelledby="discover-soon-recent">
      <h2 id="discover-soon-recent" class="text-base font-semibold">{{ t('discover.page.justOut') }}</h2>
      <DiscoveryGrid :items="recent" :requested="requested" :label-for="releaseLabel" @select="showDetails" @dismiss="hide" />
    </section>

    <div v-if="(cursor && !partial) || partial || outcome === 'unavailable'" class="flex flex-wrap justify-center gap-2">
      <Button v-if="cursor && !partial" variant="outline" :disabled="loading || cooling" @click="showMore">
        <LoaderCircle v-if="loading" class="size-4 motion-safe:animate-spin" aria-hidden="true" />
        <Plus v-else class="size-4" aria-hidden="true" />{{ t('discover.page.moreAuthors') }}
      </Button>
      <Button v-if="partial || outcome === 'unavailable'" variant="outline" :disabled="loading || cooling" @click="retry">{{
        t('common.retry')
      }}</Button>
    </div>

    <ConfirmDialog
      :open="asking"
      :busy="loading"
      :destructive="false"
      :title="t('discover.title')"
      :description="t('discover.privacy', { sources: sourceNames })"
      :confirm-label="t('discover.page.soonShow')"
      @confirm="confirm"
      @cancel="cancel"
    />
    <DiscoveryDetailsSheet
      :item="selected"
      :can-request="canRequest"
      :requests="requestsFor(selected)"
      @close="closeDetails"
      @requested="markRequested"
    />
  </div>
</template>
