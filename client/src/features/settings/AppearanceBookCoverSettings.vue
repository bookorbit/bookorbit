<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { Image } from '@lucide/vue'
import { COVER_SEARCH_DEFAULT_PROVIDERS, type CoverSearchDefaultProvider } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import {
  useDisplaySettings,
  type BookCoverDisplayMode,
  type BookDetailCoverTint,
  type BookShadowStrength,
  type BookSpineOverlay,
  type CardOverlayKey,
  type FormatBadgeStyle,
  type PlaceholderCoverStyle,
} from '@/composables/useDisplaySettings'
import BookCardFormatBadges from '@/features/book/components/BookCardFormatBadges.vue'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'
import { useCoverSearchPreferences } from '@/features/book/composables/useCoverSearchPreferences'
import { usePublicDemo } from '@/composables/usePublicDemo'

const { t } = useI18n()

const {
  cardOverlays,
  formatBadgeStyle,
  bookSpineOverlay,
  showSpineOnComics,
  bookShadowStrength,
  bookCoverDisplayMode,
  bookDetailCoverTint,
  placeholderCoverStyle,
} = useDisplaySettings()
const {
  defaultProvider: defaultCoverSearchProvider,
  isLoading: isCoverSearchPreferenceLoading,
  isSaving: isCoverSearchPreferenceSaving,
  load: loadCoverSearchPreferences,
  update: updateCoverSearchPreferences,
} = useCoverSearchPreferences()

// Bibliographic sample data, so it stays untranslated like any other book in the library. The set
// spans short and long titles, a series, and several genres, since each style colours by genre.
interface PlaceholderSample {
  title: string
  subtitle: string | null
  authors: string[]
  seriesName: string | null
  seriesIndex: string | null
  genres: string[]
  seed: string
}

const PLACEHOLDER_SAMPLES: PlaceholderSample[] = [
  {
    title: 'Emma',
    subtitle: null,
    authors: ['Jane Austen'],
    seriesName: null,
    seriesIndex: null,
    genres: ['Romance', 'Classics'],
    seed: 'sample-emma',
  },
  {
    title: 'The Hound of the Baskervilles',
    subtitle: null,
    authors: ['Arthur Conan Doyle'],
    seriesName: 'Sherlock Holmes',
    seriesIndex: '3',
    genres: ['Mystery'],
    seed: 'sample-hound',
  },
  {
    title: 'Frankenstein',
    subtitle: 'The Modern Prometheus',
    authors: ['Mary Shelley'],
    seriesName: null,
    seriesIndex: null,
    genres: ['Horror', 'Classics'],
    seed: 'sample-frankenstein',
  },
  {
    title: 'Twenty Thousand Leagues Under the Seas',
    subtitle: null,
    authors: ['Jules Verne'],
    seriesName: null,
    seriesIndex: null,
    genres: ['Science Fiction'],
    seed: 'sample-leagues',
  },
  {
    title: "Alice's Adventures in Wonderland",
    subtitle: null,
    authors: ['Lewis Carroll'],
    seriesName: null,
    seriesIndex: null,
    genres: ['Fantasy'],
    seed: 'sample-alice',
  },
  {
    title: 'Meditations',
    subtitle: null,
    authors: ['Marcus Aurelius'],
    seriesName: null,
    seriesIndex: null,
    genres: ['Philosophy'],
    seed: 'sample-meditations',
  },
]

const hoveredPlaceholderStyle = ref<PlaceholderCoverStyle | null>(null)
const shownPlaceholderStyle = computed(() => hoveredPlaceholderStyle.value ?? placeholderCoverStyle.value)

const placeholderStyleOptions = computed<{ id: PlaceholderCoverStyle; label: string }[]>(() => [
  { id: 'bauhaus', label: t('settings.appearance.bookCovers.placeholderStyle.options.bauhaus') },
  { id: 'constructivist', label: t('settings.appearance.bookCovers.placeholderStyle.options.constructivist') },
  { id: 'memphis', label: t('settings.appearance.bookCovers.placeholderStyle.options.memphis') },
  { id: 'clothbound', label: t('settings.appearance.bookCovers.placeholderStyle.options.clothbound') },
  { id: 'poster', label: t('settings.appearance.bookCovers.placeholderStyle.options.poster') },
  { id: 'aurora', label: t('settings.appearance.bookCovers.placeholderStyle.options.aurora') },
  { id: 'vista', label: t('settings.appearance.bookCovers.placeholderStyle.options.vista') },
  { id: 'marbled', label: t('settings.appearance.bookCovers.placeholderStyle.options.marbled') },
  { id: 'paperback', label: t('settings.appearance.bookCovers.placeholderStyle.options.paperback') },
])

const coverSearchProviderOptions = computed<{ id: CoverSearchDefaultProvider; label: string }[]>(() => [
  { id: 'duckduckgo', label: 'DuckDuckGo' },
  { id: 'itunes', label: 'iTunes' },
  { id: 'all', label: t('book.detail.coverSearch.allSources') },
])

const overlayOptions = computed<{ key: CardOverlayKey; label: string; hint: string }[]>(() => [
  {
    key: 'progress-bar',
    label: t('settings.appearance.bookCovers.overlays.progressBar.label'),
    hint: t('settings.appearance.bookCovers.overlays.progressBar.hint'),
  },
  {
    key: 'format',
    label: t('settings.appearance.bookCovers.overlays.format.label'),
    hint: t('settings.appearance.bookCovers.overlays.format.hint'),
  },
  {
    key: 'rating',
    label: t('settings.appearance.bookCovers.overlays.rating.label'),
    hint: t('settings.appearance.bookCovers.overlays.rating.hint'),
  },
  {
    key: 'read-status',
    label: t('settings.appearance.bookCovers.overlays.readStatus.label'),
    hint: t('settings.appearance.bookCovers.overlays.readStatus.hint'),
  },
  {
    key: 'series-position',
    label: t('settings.appearance.bookCovers.overlays.seriesPosition.label'),
    hint: t('settings.appearance.bookCovers.overlays.seriesPosition.hint'),
  },
  {
    key: 'lock-status',
    label: t('settings.appearance.bookCovers.overlays.lockStatus.label'),
    hint: t('settings.appearance.bookCovers.overlays.lockStatus.hint'),
  },
  {
    key: 'story-guide',
    label: t('settings.appearance.bookCovers.overlays.storyGuide.label'),
    hint: t('settings.appearance.bookCovers.overlays.storyGuide.hint'),
  },
])

// One book in three formats, so every style has something to fold; sample data like the placeholder books.
const FORMAT_BADGE_PREVIEW_KEYS = ['epub', 'm4b', 'pdf']
const formatBadgePreviewBook = PLACEHOLDER_SAMPLES[0]!

const formatBadgeStyleOptions = computed<{ id: FormatBadgeStyle; label: string; hint: string }[]>(() => [
  {
    id: 'primary',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.primary.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.primary.hint'),
  },
  {
    id: 'bubble',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.bubble.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.bubble.hint'),
  },
  {
    id: 'underline',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.underline.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.underline.hint'),
  },
  {
    id: 'pips',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.pips.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.pips.hint'),
  },
  {
    id: 'seal',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.seal.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.seal.hint'),
  },
  {
    id: 'dots',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.dots.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.dots.hint'),
  },
  {
    id: 'kinds',
    label: t('settings.appearance.bookCovers.formatBadgeStyle.options.kinds.label'),
    hint: t('settings.appearance.bookCovers.formatBadgeStyle.options.kinds.hint'),
  },
])

const bookSpineOptions = computed<{ id: BookSpineOverlay; label: string; hint: string }[]>(() => [
  {
    id: 'off',
    label: t('settings.appearance.bookCovers.spine.off.label'),
    hint: t('settings.appearance.bookCovers.spine.off.hint'),
  },
  {
    id: 'subtle',
    label: t('settings.appearance.bookCovers.spine.subtle.label'),
    hint: t('settings.appearance.bookCovers.spine.subtle.hint'),
  },
  {
    id: 'strong',
    label: t('settings.appearance.bookCovers.spine.strong.label'),
    hint: t('settings.appearance.bookCovers.spine.strong.hint'),
  },
])

const bookShadowOptions = computed<{ id: BookShadowStrength; label: string; hint: string }[]>(() => [
  {
    id: 'default',
    label: t('settings.appearance.bookCovers.shadow.default.label'),
    hint: t('settings.appearance.bookCovers.shadow.default.hint'),
  },
  {
    id: 'strong',
    label: t('settings.appearance.bookCovers.shadow.strong.label'),
    hint: t('settings.appearance.bookCovers.shadow.strong.hint'),
  },
])

const bookCoverDisplayOptions = computed<{ id: BookCoverDisplayMode; label: string; hint: string }[]>(() => [
  {
    id: 'blurred-fit',
    label: t('settings.appearance.bookCovers.displayMode.blurredFit.label'),
    hint: t('settings.appearance.bookCovers.displayMode.blurredFit.hint'),
  },
  {
    id: 'fill-crop',
    label: t('settings.appearance.bookCovers.displayMode.fillCrop.label'),
    hint: t('settings.appearance.bookCovers.displayMode.fillCrop.hint'),
  },
  {
    id: 'natural-bottom',
    label: t('settings.appearance.bookCovers.displayMode.naturalBottom.label'),
    hint: t('settings.appearance.bookCovers.displayMode.naturalBottom.hint'),
  },
])

const bookDetailCoverTintOptions = computed<{ id: BookDetailCoverTint; label: string; hint: string }[]>(() => [
  {
    id: 'off',
    label: t('settings.appearance.bookCovers.detailCoverTint.off.label'),
    hint: t('settings.appearance.bookCovers.detailCoverTint.off.hint'),
  },
  {
    id: 'single',
    label: t('settings.appearance.bookCovers.detailCoverTint.single.label'),
    hint: t('settings.appearance.bookCovers.detailCoverTint.single.hint'),
  },
  {
    id: 'duotone',
    label: t('settings.appearance.bookCovers.detailCoverTint.duotone.label'),
    hint: t('settings.appearance.bookCovers.detailCoverTint.duotone.hint'),
  },
])

function toggleOverlay(key: CardOverlayKey) {
  const idx = cardOverlays.value.indexOf(key)
  if (idx === -1) cardOverlays.value = [...cardOverlays.value, key]
  else cardOverlays.value = cardOverlays.value.filter((k) => k !== key)
}

function setFormatBadgeStyle(style: FormatBadgeStyle) {
  formatBadgeStyle.value = style
}

function setBookSpineOverlay(mode: BookSpineOverlay) {
  bookSpineOverlay.value = mode
}

function setBookShadowStrength(mode: BookShadowStrength) {
  bookShadowStrength.value = mode
}

function setPlaceholderCoverStyle(style: PlaceholderCoverStyle) {
  placeholderCoverStyle.value = style
}

function previewPlaceholderStyle(style: PlaceholderCoverStyle) {
  hoveredPlaceholderStyle.value = style
}

function endPlaceholderPreview() {
  hoveredPlaceholderStyle.value = null
}

function setBookCoverDisplayMode(mode: BookCoverDisplayMode) {
  bookCoverDisplayMode.value = mode
}

function setBookDetailCoverTint(mode: BookDetailCoverTint) {
  bookDetailCoverTint.value = mode
}

async function handleDefaultCoverSearchProviderChange(event: Event) {
  const value = (event.currentTarget as HTMLSelectElement).value
  if (!COVER_SEARCH_DEFAULT_PROVIDERS.includes(value as CoverSearchDefaultProvider)) return

  const saved = await updateCoverSearchPreferences(value as CoverSearchDefaultProvider)
  if (!saved) toast.error(t('settings.appearance.bookCovers.coverSearch.saveError'))
}

// A demo visitor cannot search for covers, so the provider choice is neither shown nor loaded.
const { publicDemo } = usePublicDemo()

onMounted(async () => {
  if (publicDemo.value) return
  const loaded = await loadCoverSearchPreferences()
  if (!loaded) toast.error(t('settings.appearance.bookCovers.coverSearch.loadError'))
})
</script>

<template>
  <div>
    <p class="settings-group-label">
      {{ t('settings.appearance.bookCovers.title') }}
    </p>
    <div class="settings-card mb-4">
      <div v-if="!publicDemo" class="settings-row">
        <div>
          <label for="default-cover-search-provider" class="settings-label">
            {{ t('settings.appearance.bookCovers.coverSearch.label') }}
          </label>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.coverSearch.hint') }}
          </p>
        </div>
        <select
          id="default-cover-search-provider"
          :value="defaultCoverSearchProvider"
          class="h-9 min-w-40 rounded-md border border-input bg-background px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          :disabled="isCoverSearchPreferenceLoading || isCoverSearchPreferenceSaving"
          @change="handleDefaultCoverSearchProviderChange"
        >
          <option v-for="provider in coverSearchProviderOptions" :key="provider.id" :value="provider.id">
            {{ provider.label }}
          </option>
        </select>
      </div>
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div>
          <p id="placeholder-style-label" class="settings-label">
            {{ t('settings.appearance.bookCovers.placeholderStyle.title') }}
          </p>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.placeholderStyle.hint') }}
          </p>
        </div>
        <div
          class="mt-3 inline-flex max-w-full flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/50 p-1"
          role="group"
          aria-labelledby="placeholder-style-label"
          @mouseleave="endPlaceholderPreview"
          @focusout="endPlaceholderPreview"
        >
          <button
            v-for="opt in placeholderStyleOptions"
            :key="opt.id"
            type="button"
            class="rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :class="placeholderCoverStyle === opt.id ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'"
            :aria-pressed="placeholderCoverStyle === opt.id"
            @click="setPlaceholderCoverStyle(opt.id)"
            @mouseenter="previewPlaceholderStyle(opt.id)"
            @focus="previewPlaceholderStyle(opt.id)"
          >
            {{ opt.label }}
          </button>
        </div>
        <div class="mt-4 grid grid-cols-3 gap-3 sm:grid-cols-6" data-testid="placeholder-style-preview">
          <span v-for="sample in PLACEHOLDER_SAMPLES" :key="sample.seed" class="relative block aspect-[2/3] overflow-hidden rounded-sm shadow-sm">
            <BookCoverPlaceholder
              :title="sample.title"
              :subtitle="sample.subtitle"
              :authors="sample.authors"
              :series-name="sample.seriesName"
              :series-index="sample.seriesIndex"
              :genres="sample.genres"
              :seed="sample.seed"
              :variant="shownPlaceholderStyle"
            />
          </span>
        </div>
      </div>
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div>
          <p class="settings-label">
            {{ t('settings.appearance.bookCovers.displayMode.title') }}
          </p>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.displayMode.hint') }}
          </p>
        </div>
        <div class="mt-3 grid gap-2 md:grid-cols-3">
          <button
            v-for="opt in bookCoverDisplayOptions"
            :key="opt.id"
            class="rounded-md border px-3 py-2 text-left transition-colors"
            :class="
              bookCoverDisplayMode === opt.id
                ? 'border-primary bg-primary/8 text-primary'
                : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
            "
            @click="setBookCoverDisplayMode(opt.id)"
          >
            <span class="flex items-center gap-1.5 text-xs font-semibold">
              <Image :size="12" />
              {{ opt.label }}
            </span>
            <span class="mt-0.5 block text-[11px] leading-snug opacity-80">{{ opt.hint }}</span>
          </button>
        </div>
      </div>
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div>
          <p class="settings-label">
            {{ t('settings.appearance.bookCovers.spine.title') }}
          </p>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.spine.hint') }}
          </p>
        </div>
        <div class="mt-3 grid gap-2 sm:grid-cols-3">
          <button
            v-for="opt in bookSpineOptions"
            :key="opt.id"
            class="rounded-md border px-3 py-2 text-left transition-colors"
            :class="
              bookSpineOverlay === opt.id
                ? 'border-primary bg-primary/8 text-primary'
                : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
            "
            @click="setBookSpineOverlay(opt.id)"
          >
            <p class="text-xs font-semibold">{{ opt.label }}</p>
            <p class="mt-0.5 text-[11px] leading-snug opacity-80">
              {{ opt.hint }}
            </p>
          </button>
        </div>
      </div>
      <div class="flex items-center justify-between gap-3 px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div class="min-w-0">
          <p class="settings-label">
            {{ t('settings.appearance.bookCovers.showSpineOnComics.label') }}
          </p>
          <p class="settings-hint overflow-hidden text-ellipsis whitespace-nowrap md:whitespace-normal md:overflow-visible">
            {{ t('settings.appearance.bookCovers.showSpineOnComics.hint') }}
          </p>
        </div>
        <ToggleSwitch v-model="showSpineOnComics" />
      </div>
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div>
          <p class="settings-label">
            {{ t('settings.appearance.bookCovers.detailCoverTint.title') }}
          </p>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.detailCoverTint.hint') }}
          </p>
        </div>
        <div class="mt-3 grid gap-2 sm:grid-cols-3">
          <button
            v-for="opt in bookDetailCoverTintOptions"
            :key="opt.id"
            class="rounded-md border px-3 py-2 text-left transition-colors"
            :class="
              bookDetailCoverTint === opt.id
                ? 'border-primary bg-primary/8 text-primary'
                : 'border-border text-muted-foreground hover:border-muted-foreground/40 hover:text-foreground'
            "
            @click="setBookDetailCoverTint(opt.id)"
          >
            <p class="text-xs font-semibold">{{ opt.label }}</p>
            <p class="mt-0.5 text-[11px] leading-snug opacity-80">
              {{ opt.hint }}
            </p>
          </button>
        </div>
      </div>
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <div>
          <p class="settings-label">
            {{ t('settings.appearance.bookCovers.shadow.title') }}
          </p>
          <p class="settings-hint">
            {{ t('settings.appearance.bookCovers.shadow.hint') }}
          </p>
        </div>
        <div class="mt-3 flex items-center gap-1 p-1 rounded-lg border border-border bg-muted/50 self-start">
          <button
            v-for="opt in bookShadowOptions"
            :key="opt.id"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
            :class="bookShadowStrength === opt.id ? 'bg-background shadow-xs text-foreground' : 'text-muted-foreground hover:text-foreground'"
            @click="setBookShadowStrength(opt.id)"
          >
            {{ opt.label }}
          </button>
        </div>
      </div>
    </div>

    <div class="settings-card">
      <div class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
        <p class="settings-label">
          {{ t('settings.appearance.bookCovers.overlays.title') }}
        </p>
        <p class="settings-hint">
          {{ t('settings.appearance.bookCovers.overlays.hint') }}
        </p>
      </div>
      <template v-for="opt in overlayOptions" :key="opt.key">
        <div class="flex items-center justify-between gap-3 px-4 py-3 md:px-5 md:py-3.5 bg-card">
          <div class="min-w-0">
            <p class="settings-label">{{ opt.label }}</p>
            <p class="settings-hint overflow-hidden text-ellipsis whitespace-nowrap md:whitespace-normal md:overflow-visible">
              {{ opt.hint }}
            </p>
          </div>
          <ToggleSwitch :model-value="cardOverlays.includes(opt.key)" @update:model-value="toggleOverlay(opt.key)" />
        </div>
        <div v-if="opt.key === 'format' && cardOverlays.includes('format')" class="px-4 py-3.5 md:px-5 md:py-4 bg-card">
          <div>
            <p id="format-badge-style-label" class="settings-label">
              {{ t('settings.appearance.bookCovers.formatBadgeStyle.title') }}
            </p>
            <p class="settings-hint">
              {{ t('settings.appearance.bookCovers.formatBadgeStyle.hint') }}
            </p>
          </div>
          <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4" role="group" aria-labelledby="format-badge-style-label">
            <button
              v-for="style in formatBadgeStyleOptions"
              :key="style.id"
              type="button"
              class="flex flex-col rounded-md border p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :class="formatBadgeStyle === style.id ? 'border-primary bg-primary/8' : 'border-border hover:border-muted-foreground/40'"
              :aria-pressed="formatBadgeStyle === style.id"
              :data-testid="`format-badge-style-${style.id}`"
              @click="setFormatBadgeStyle(style.id)"
            >
              <span class="relative block aspect-[2/3] w-full overflow-hidden rounded-sm" aria-hidden="true">
                <BookCoverPlaceholder
                  :title="formatBadgePreviewBook.title"
                  :subtitle="formatBadgePreviewBook.subtitle"
                  :authors="formatBadgePreviewBook.authors"
                  :series-name="formatBadgePreviewBook.seriesName"
                  :series-index="formatBadgePreviewBook.seriesIndex"
                  :genres="formatBadgePreviewBook.genres"
                  :seed="formatBadgePreviewBook.seed"
                  :variant="placeholderCoverStyle"
                />
                <BookCardFormatBadges :own-keys="FORMAT_BADGE_PREVIEW_KEYS" :badge-style="style.id" />
              </span>
              <span class="mt-2 block text-xs font-semibold" :class="formatBadgeStyle === style.id ? 'text-primary' : 'text-foreground'">{{
                style.label
              }}</span>
              <span class="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{{ style.hint }}</span>
            </button>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
