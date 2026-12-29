<script setup lang="ts">
import { computed, onMounted, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bookmark, LoaderCircle } from '@lucide/vue'
import type { DiscoverSuggestion } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { useDiscoverySources } from '../../composables/useDiscovery'
import { useDiscoveryList } from '../../composables/useDiscoveryList'
import { useDiscoveryMarks } from '../../composables/useDiscoveryMarks'
import { useCanRequestFromDiscovery, useDiscoveryRequests } from '../../composables/useDiscoveryRequests'
import { asSuggestion } from '../../lib/works'
import DiscoveryDetailsSheet from '../DiscoveryDetailsSheet.vue'
import DiscoveryGrid from '../DiscoveryGrid.vue'

const { t } = useI18n()
const sources = useDiscoverySources()
const { works, loading, failed, loaded, hasMore, load } = useDiscoveryList('saved')
const { isSaved, isShown, hide } = useDiscoveryMarks()
const canRequest = useCanRequestFromDiscovery()
const selected = shallowRef<DiscoverSuggestion | null>(null)
/** Unsaved or hidden here drop off at once; the server forgets them too. */
const items = computed(() => works.value.map((work) => asSuggestion(work, true)).filter((item) => isSaved(item) && isShown(item)))
const { requested, requestsFor, markRequested } = useDiscoveryRequests(items, canRequest)

onMounted(() => void load())

function showDetails(item: DiscoverSuggestion) {
  selected.value = item
}
function closeDetails() {
  selected.value = null
}
function dismiss(item: DiscoverSuggestion) {
  void hide(item)
}
function loadMore() {
  void load(true)
}
function retry() {
  void load()
}
</script>

<template>
  <div class="space-y-4">
    <p v-if="loading && !loaded" role="status" class="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle class="size-4 motion-safe:animate-spin" aria-hidden="true" />{{ t('discover.page.loadingList') }}
    </p>
    <div v-else-if="failed && !items.length" role="status" class="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
      {{ t('discover.page.listFailed') }}<Button variant="outline" size="sm" @click="retry">{{ t('common.retry') }}</Button>
    </div>
    <div
      v-else-if="loaded && !items.length"
      class="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border px-6 py-10 text-center"
    >
      <Bookmark class="size-6 text-muted-foreground" aria-hidden="true" />
      <p class="max-w-md text-sm text-muted-foreground">{{ t('discover.page.savedEmpty') }}</p>
    </div>
    <DiscoveryGrid
      v-if="items.length"
      :items="items"
      :requested="requested"
      :show-sources="sources.length > 1"
      @select="showDetails"
      @dismiss="dismiss"
    />
    <div v-if="hasMore && loaded" class="flex justify-center">
      <Button variant="outline" :disabled="loading" @click="loadMore">{{ t('discover.page.loadMore') }}</Button>
    </div>
    <DiscoveryDetailsSheet
      :item="selected"
      :can-request="canRequest"
      :requests="requestsFor(selected)"
      @close="closeDetails"
      @requested="markRequested"
    />
  </div>
</template>
