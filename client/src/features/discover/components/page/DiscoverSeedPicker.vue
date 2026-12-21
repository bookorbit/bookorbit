<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { watchDebounced } from '@vueuse/core'
import { Check, ChevronDown, Plus, X } from '@lucide/vue'
import { DISCOVERY_MAX_PICKED } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useCollections } from '@/features/collection/composables/useCollections'
import { useSmartScopes } from '@/features/smart-scope/composables/useSmartScopes'
import { api } from '@/lib/api'
import type { DiscoverySeedChoice } from '../../lib/seeds'

interface FoundBook {
  id: number
  title: string | null
  libraryName: string
}

const props = defineProps<{ choice: DiscoverySeedChoice }>()
const emit = defineEmits<{ choose: [choice: DiscoverySeedChoice] }>()
const { t } = useI18n()
const open = ref(false)
const { collections, loaded: collectionsLoaded, fetchCollections } = useCollections()
const { smartScopes, loaded: scopesLoaded, fetchSmartScopes } = useSmartScopes()
const query = ref('')
const found = shallowRef<FoundBook[]>([])
const picked = shallowRef<FoundBook[]>([])
/** The text the shown results answer, so "nothing found" never shows for a search still on its way. */
const searchedFor = ref('')
const searchId = `discover-pick-${useId()}`

const label = computed(() => {
  const choice = props.choice
  if (choice.kind === 'collection') return collections.value.find((item) => item.id === choice.id)?.name ?? t('discover.page.aCollection')
  if (choice.kind === 'scope') return smartScopes.value.find((item) => item.id === choice.id)?.name ?? t('discover.page.aScope')
  if (choice.kind === 'books') return t('discover.page.pickedBooks', { count: choice.ids.length })
  if (choice.kind === 'like') return t('discover.page.likeTitle', { title: choice.title })
  return t('discover.page.yourReading')
})
const full = computed(() => picked.value.length >= DISCOVERY_MAX_PICKED)

watch(open, (isOpen) => {
  if (!isOpen) return
  if (!collectionsLoaded.value) void fetchCollections()
  if (!scopesLoaded.value) void fetchSmartScopes()
})

watchDebounced(
  query,
  async (text, _, onCleanup) => {
    const q = text.trim()
    if (q.length < 2) {
      found.value = []
      searchedFor.value = ''
      return
    }
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const response = await api(`/api/v1/books/search?${new URLSearchParams({ q, limit: '8' })}`, { signal: controller.signal })
      if (!response.ok || controller.signal.aborted) return
      found.value = (await response.json()) as FoundBook[]
      searchedFor.value = q
    } catch {
      // A failed search leaves the other choices usable.
    }
  },
  { debounce: 250 },
)

function choose(choice: DiscoverySeedChoice) {
  open.value = false
  emit('choose', choice)
}
function chooseReading() {
  choose({ kind: 'library' })
}
function chooseCollection(id: number) {
  choose({ kind: 'collection', id })
}
function chooseScope(id: number) {
  choose({ kind: 'scope', id })
}
const pickedIds = computed(() => new Set(picked.value.map((book) => book.id)))

/** A found book is a toggle: its row shows whether it is in, so the choice is never out of sight. */
function toggleBook(book: FoundBook) {
  if (pickedIds.value.has(book.id)) removeBook(book)
  else if (!full.value) picked.value = [...picked.value, book]
}
function removeBook(book: FoundBook) {
  picked.value = picked.value.filter((entry) => entry.id !== book.id)
}
function choosePicked() {
  if (picked.value.length) choose({ kind: 'books', ids: picked.value.map((book) => book.id) })
}
function isChosen(kind: 'collection' | 'scope', id: number) {
  return props.choice.kind === kind && props.choice.id === id
}
</script>

<template>
  <Popover v-model:open="open">
    <PopoverTrigger as-child>
      <Button variant="outline" size="sm" class="max-w-full gap-1.5" data-testid="discover-seed-picker">
        <span class="text-muted-foreground">{{ t('discover.page.basedOn') }}</span>
        <span class="truncate font-semibold">{{ label }}</span>
        <ChevronDown class="size-4 shrink-0" aria-hidden="true" />
      </Button>
    </PopoverTrigger>
    <PopoverContent align="start" class="flex max-h-[min(70vh,36rem)] w-80 max-w-[calc(100vw-2rem)] flex-col p-0">
      <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-2 text-sm">
        <button type="button" :class="['discover-option', choice.kind === 'library' && 'text-primary']" @click="chooseReading">
          <span class="min-w-0 flex-1">
            <span class="block font-medium">{{ t('discover.page.yourReading') }}</span>
            <span class="block text-xs text-muted-foreground">{{ t('discover.page.yourReadingHint') }}</span>
          </span>
          <Check v-if="choice.kind === 'library'" class="size-4 shrink-0" aria-hidden="true" />
        </button>

        <section v-if="collections.length" :aria-label="t('discover.page.collections')">
          <h3 class="px-2 pb-1 text-xs font-semibold text-muted-foreground">{{ t('discover.page.collections') }}</h3>
          <button
            v-for="collection in collections"
            :key="collection.id"
            type="button"
            :class="['discover-option', isChosen('collection', collection.id) && 'text-primary']"
            @click="chooseCollection(collection.id)"
          >
            <span class="min-w-0 flex-1 truncate">{{ collection.name }}</span>
            <Check v-if="isChosen('collection', collection.id)" class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </section>

        <section v-if="smartScopes.length" :aria-label="t('discover.page.scopes')">
          <h3 class="px-2 pb-1 text-xs font-semibold text-muted-foreground">{{ t('discover.page.scopes') }}</h3>
          <button
            v-for="scope in smartScopes"
            :key="scope.id"
            type="button"
            :class="['discover-option', isChosen('scope', scope.id) && 'text-primary']"
            @click="chooseScope(scope.id)"
          >
            <span class="min-w-0 flex-1 truncate">{{ scope.name }}</span>
            <Check v-if="isChosen('scope', scope.id)" class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </section>

        <section class="space-y-2 px-2" :aria-label="t('discover.page.pickBooks')">
          <h3 class="text-xs font-semibold text-muted-foreground">
            <label :for="searchId">{{ t('discover.page.pickBooks') }}</label>
          </h3>
          <Input :id="searchId" v-model="query" type="search" :placeholder="t('discover.page.searchLibrary')" autocomplete="off" />
          <ul v-if="found.length" class="space-y-0.5">
            <li v-for="book in found" :key="book.id">
              <button
                type="button"
                :class="['discover-option', pickedIds.has(book.id) && 'text-primary']"
                :disabled="full && !pickedIds.has(book.id)"
                :aria-pressed="pickedIds.has(book.id)"
                data-testid="discover-found-book"
                @click="toggleBook(book)"
              >
                <span class="min-w-0 flex-1">
                  <span class="block truncate">{{ book.title }}</span>
                  <span class="block truncate text-xs text-muted-foreground">{{ book.libraryName }}</span>
                </span>
                <Check v-if="pickedIds.has(book.id)" class="size-4 shrink-0" aria-hidden="true" />
                <Plus v-else class="size-4 shrink-0" aria-hidden="true" />
              </button>
            </li>
          </ul>
          <p v-else-if="searchedFor && searchedFor === query.trim()" class="px-2 text-xs text-muted-foreground">
            {{ t('discover.page.noBooksFound') }}
          </p>
        </section>
      </div>
      <!-- Outside the scrolling list, so what was chosen and the way to use it stay in view. -->
      <div v-if="picked.length" class="shrink-0 space-y-2 border-t border-border p-2" data-testid="discover-picked">
        <ul class="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto" :aria-label="t('discover.page.chosenBooks')">
          <li v-for="book in picked" :key="book.id" class="flex max-w-full items-center gap-1 rounded-full bg-muted py-0.5 ps-2.5 pe-1 text-xs">
            <span class="truncate">{{ book.title }}</span>
            <button
              type="button"
              class="rounded-full p-0.5 text-foreground hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              :aria-label="t('discover.page.removeBook', { title: book.title })"
              @click="removeBook(book)"
            >
              <X class="size-3.5" aria-hidden="true" />
            </button>
          </li>
        </ul>
        <Button size="sm" class="w-full" @click="choosePicked">
          {{ t('discover.page.usePicked', { count: picked.length }) }}
        </Button>
      </div>
    </PopoverContent>
  </Popover>
</template>

<style scoped>
.discover-option {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.5rem;
  border-radius: calc(var(--radius) - 2px);
  padding: 0.375rem 0.5rem;
  text-align: start;
}
.discover-option:hover:not(:disabled) {
  background: var(--accent);
}
.discover-option:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
.discover-option:disabled {
  opacity: 0.5;
}
</style>
