<script setup lang="ts">
import { computed, onMounted, shallowRef, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { ChevronDown, LoaderCircle, Plus } from '@lucide/vue'
import type { DiscoverSuggestion, DiscoverySource } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select } from '@/components/ui/select'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatConjunctionList, formatList, formatNumber } from '@/i18n/formatters'
import { useDiscovery, useDiscoverySources } from '../../composables/useDiscovery'
import { DISCOVERY_RATING_MATCH_MODES, useDiscoveryFilters, type DiscoveryFormat } from '../../composables/useDiscoveryFilters'
import { useDiscoveryMessage } from '../../composables/useDiscoveryMessage'
import { useCanRequestFromDiscovery, useDiscoveryRequests } from '../../composables/useDiscoveryRequests'
import { seedPath, seedQuery, type DiscoverySeedChoice } from '../../lib/seeds'
import { sourceLabelKey } from '../../lib/sources'
import DiscoveryDetailsSheet from '../DiscoveryDetailsSheet.vue'
import DiscoveryGrid from '../DiscoveryGrid.vue'
import DiscoverSeedPicker from './DiscoverSeedPicker.vue'

/** The parent keys this panel by its seed choice, so a new choice starts a new list. */
const props = defineProps<{ choice: DiscoverySeedChoice }>()
const { t } = useI18n()
const router = useRouter()
const sources = useDiscoverySources()
const sourceNames = computed(() => formatConjunctionList(sources.value.map((source) => t(sourceLabelKey(source)))))
const { suggestions, dismiss, asking, loading, outcome, partial, cursor, cooling, restored, start, confirm, cancel, more, resume } = useDiscovery(
  seedPath(props.choice),
  { capped: false },
)
const canRequest = useCanRequestFromDiscovery()
const { requested, requestsFor, markRequested } = useDiscoveryRequests(suggestions, canRequest)
const { filters, formatShown, ratingSources, minRatings, ratingCutoffs, active, passes, setMinRating, reset } = useDiscoveryFilters(
  sources,
  suggestions,
)
const message = useDiscoveryMessage({ loading, cooling, partial, suggestions, outcome }, sourceNames)
const selected = shallowRef<DiscoverSuggestion | null>(null)

const shown = computed(() => suggestions.value.filter(passes))
const filteredOut = computed(() => suggestions.value.length > 0 && !shown.value.length)
const showIntro = computed(() => !loading.value && !outcome.value && !asking.value)
/** Picked books and "More like this" were a click already, so they look up at once; the rest wait to be asked. */
const asked = computed(() => props.choice.kind === 'books' || props.choice.kind === 'like')
const FORMATS: DiscoveryFormat[] = ['all', 'audio', 'book']
const ratingId = useId()
const ratingSummary = computed(() => {
  const cutoffs = ratingCutoffs.value.map(({ source, minimum }) =>
    t('discover.page.siteRatingCutoff', { source: t(sourceLabelKey(source)), rating: formatRating(minimum) }),
  )
  return cutoffs.length ? formatList(cutoffs) : t('discover.page.anyRating')
})

onMounted(() => {
  if (restored) return
  if (asked.value) start()
  else resume()
})

function choose(choice: DiscoverySeedChoice) {
  void router.push({ name: 'discover', query: seedQuery(choice) })
}
function setFormat(format: DiscoveryFormat) {
  filters.value = { ...filters.value, format }
}
function setRating(source: DiscoverySource, event: Event) {
  setMinRating(source, (event.currentTarget as HTMLInputElement).valueAsNumber)
}
function setRatingMatch(value: string | number) {
  const ratingMatch = DISCOVERY_RATING_MATCH_MODES.find((mode) => mode === value)
  if (ratingMatch) filters.value = { ...filters.value, ratingMatch }
}
function formatRating(rating: number) {
  return formatNumber(rating, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
}
function ratingLabel(source: DiscoverySource) {
  const minimum = minRatings.value[source]
  return minimum ? t('discover.page.atLeast', { rating: formatRating(minimum) }) : t('discover.page.anyRating')
}
function toggleSequels() {
  filters.value = { ...filters.value, skipSequels: !filters.value.skipSequels }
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
  <div class="space-y-4">
    <div class="flex flex-wrap items-center gap-2" data-testid="discover-toolbar">
      <DiscoverSeedPicker :choice="choice" @choose="choose" />
      <div v-if="formatShown" class="flex rounded-md border border-border p-0.5" role="group" :aria-label="t('discover.page.format')">
        <Button
          v-for="format in FORMATS"
          :key="format"
          variant="ghost"
          size="sm"
          class="h-7 px-2.5"
          :class="filters.format === format ? 'bg-accent text-primary' : 'text-foreground'"
          :aria-pressed="filters.format === format"
          @click="setFormat(format)"
          >{{ t(`discover.page.formats.${format}`) }}</Button
        >
      </div>
      <Popover v-if="ratingSources.length">
        <PopoverTrigger as-child>
          <Button variant="outline" size="sm" class="max-w-full" :class="ratingCutoffs.length ? 'border-primary text-primary' : ''">
            <span class="truncate">{{ ratingSummary }}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" class="max-w-[calc(100vw-2rem)] space-y-3" :aria-label="t('discover.page.rating')">
          <div v-for="source in ratingSources" :key="source" class="space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-sm">
              <label :for="`${ratingId}-${source}`" class="font-medium">{{ t(sourceLabelKey(source)) }}</label>
              <span aria-hidden="true" class="text-muted-foreground tabular-nums">{{ ratingLabel(source) }}</span>
            </div>
            <input
              :id="`${ratingId}-${source}`"
              type="range"
              min="0"
              max="5"
              step="0.1"
              :value="minRatings[source] ?? 0"
              :aria-valuetext="ratingLabel(source)"
              class="h-7 w-full cursor-pointer rounded-md accent-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              @input="setRating(source, $event)"
            />
          </div>
          <div v-if="ratingSources.length > 1" class="space-y-1 border-t border-border pt-3">
            <label :for="`${ratingId}-match`" class="text-sm font-medium">{{ t('discover.page.ratingMatch.label') }}</label>
            <Select
              :id="`${ratingId}-match`"
              :model-value="filters.ratingMatch"
              :aria-describedby="`${ratingId}-hint`"
              @update:model-value="setRatingMatch"
            >
              <option v-for="mode in DISCOVERY_RATING_MATCH_MODES" :key="mode" :value="mode">
                {{ t(`discover.page.ratingMatch.${mode}.label`) }}
              </option>
            </Select>
            <p :id="`${ratingId}-hint`" class="text-xs text-muted-foreground">{{ t(`discover.page.ratingMatch.${filters.ratingMatch}.hint`) }}</p>
          </div>
        </PopoverContent>
      </Popover>
      <Button
        variant="outline"
        size="sm"
        :class="filters.skipSequels ? 'border-primary text-primary' : ''"
        :aria-pressed="filters.skipSequels"
        @click="toggleSequels"
      >
        {{ t('discover.page.skipSequels') }}
      </Button>
    </div>

    <div v-if="showIntro" class="space-y-3 rounded-xl border border-border bg-card/40 p-4">
      <p class="text-sm text-muted-foreground">{{ t('discover.page.intro', { sources: sourceNames }) }}</p>
      <Button size="sm" @click="start">{{ t('discover.show') }}</Button>
    </div>

    <p v-if="message" role="status" :class="loading ? 'sr-only' : 'text-sm text-muted-foreground'">{{ message }}</p>
    <div v-if="loading && !suggestions.length" class="flex items-center gap-2 text-sm text-muted-foreground" aria-hidden="true">
      <LoaderCircle class="size-4 motion-safe:animate-spin" />{{ t('discover.loading') }}
    </div>

    <div v-if="filteredOut" class="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      <span role="status">{{ t('discover.page.filteredOut') }}</span>
      <Button variant="outline" size="sm" @click="reset">{{ t('discover.page.clearFilters') }}</Button>
    </div>

    <DiscoveryGrid
      v-if="shown.length"
      :items="shown"
      :requested="requested"
      :show-sources="sources.length > 1"
      @select="showDetails"
      @dismiss="hide"
    />

    <div v-if="(cursor && !partial) || partial || outcome === 'unavailable'" class="flex flex-wrap justify-center gap-2 pt-2">
      <Button v-if="cursor && !partial" variant="outline" :disabled="loading || cooling" @click="showMore">
        <LoaderCircle v-if="loading" class="size-4 motion-safe:animate-spin" aria-hidden="true" />
        <Plus v-else class="size-4" aria-hidden="true" />{{ t('discover.more') }}
      </Button>
      <Button v-if="partial || outcome === 'unavailable'" variant="outline" :disabled="loading || cooling" @click="retry">{{
        t('common.retry')
      }}</Button>
    </div>
    <p v-if="active && shown.length" class="text-xs text-muted-foreground" role="status">
      {{ t('discover.page.filtering', { shown: shown.length, total: suggestions.length }) }}
    </p>

    <ConfirmDialog
      :open="asking"
      :busy="loading"
      :destructive="false"
      :title="t('discover.title')"
      :description="t('discover.privacy', { sources: sourceNames })"
      :confirm-label="t('discover.show')"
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
