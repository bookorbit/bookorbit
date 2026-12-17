<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { LoaderCircle, Plus } from '@lucide/vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { formatConjunctionList, formatNumber } from '@/i18n/formatters'
import { useDiscovery, useDiscoverySources } from '../../composables/useDiscovery'
import { DISCOVERY_MIN_RATINGS, useDiscoveryFilters, type DiscoveryFormat } from '../../composables/useDiscoveryFilters'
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
const requested = useDiscoveryRequests(suggestions, canRequest)
const { filters, formatShown, active, passes, reset } = useDiscoveryFilters(sources)
const message = useDiscoveryMessage({ loading, cooling, partial, suggestions, outcome }, sourceNames)
const selected = shallowRef<DiscoverSuggestion | null>(null)

const shown = computed(() => suggestions.value.filter(passes))
const filteredOut = computed(() => suggestions.value.length > 0 && !shown.value.length)
const showIntro = computed(() => !loading.value && !outcome.value && !asking.value)
/** Picked books and "More like this" were a click already, so they look up at once; the rest wait to be asked. */
const asked = computed(() => props.choice.kind === 'books' || props.choice.kind === 'like')
const FORMATS: DiscoveryFormat[] = ['all', 'audio', 'book']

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
function setMinRating(minRating: number) {
  filters.value = { ...filters.value, minRating }
}
function toggleSequels() {
  filters.value = { ...filters.value, skipSequels: !filters.value.skipSequels }
}
function ratingLabel(rating: number) {
  return rating ? t('discover.page.atLeast', { rating: formatNumber(rating, { maximumFractionDigits: 1 }) }) : t('discover.page.anyRating')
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
      <div class="flex rounded-md border border-border p-0.5" role="group" :aria-label="t('discover.page.rating')">
        <Button
          v-for="rating in DISCOVERY_MIN_RATINGS"
          :key="rating"
          variant="ghost"
          size="sm"
          class="h-7 px-2.5"
          :class="filters.minRating === rating ? 'bg-accent text-primary' : 'text-foreground'"
          :aria-pressed="filters.minRating === rating"
          @click="setMinRating(rating)"
          >{{ ratingLabel(rating) }}</Button
        >
      </div>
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
      <span>{{ t('discover.page.filteredOut') }}</span>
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
    <p v-if="active && shown.length" class="text-xs text-muted-foreground">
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
    <DiscoveryDetailsSheet :item="selected" :can-request="canRequest" @close="closeDetails" />
  </div>
</template>
