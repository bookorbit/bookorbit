<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useElementSize } from '@vueuse/core'
import type { AuthorSummary, YourAuthor } from '@bookorbit/types'

import AuthorPortrait from '@/features/author/components/AuthorPortrait.vue'
import { formatNumber } from '@/i18n/formatters'
import { fetchYourAuthors } from '../../api/dashboard-widget.api'
import { useWidgetData } from '../../composables/useWidgetData'
import { bookLocation } from '../../lib/book-links'
import { coverRow } from '../../lib/cover-row'
import WidgetBar from '../WidgetBar.vue'
import WidgetCard from '../WidgetCard.vue'
import WidgetCover from '../WidgetCover.vue'

const ROW = { height: 84, minHeight: 76, gap: 6 }
/** With one author there is nobody to pick, so the books get that room too. */
const LONE_ROW = { height: 126, minHeight: 100, gap: 8 }
/** Room for the books in the narrowest card, until the card has been measured. */
const NARROW_ROW = 328

const { t } = useI18n()
const { data, loading, error, refresh } = useWidgetData(fetchYourAuthors)

const chosenId = ref<number | null>(null)
const authors = computed(() => (data.value?.authors ?? []).map((author) => ({ ...author, portrait: portraitOf(author) })))
const author = computed(() => authors.value.find((entry) => entry.authorId === chosenId.value) ?? authors.value[0] ?? null)
const isLone = computed(() => authors.value.length === 1)
const rowEl = ref<HTMLElement | null>(null)
const { width: rowWidth } = useElementSize(rowEl)
const row = computed(() => coverRow(author.value?.books.length ?? 0, rowWidth.value || NARROW_ROW, isLone.value ? LONE_ROW : ROW))
const books = computed(() => (author.value?.books ?? []).slice(0, row.value.count))

function portraitOf({ authorId, name, imageUrl, books }: YourAuthor): AuthorSummary {
  const cover = books.find((book) => book.hasCover)
  return {
    id: authorId,
    name,
    sortName: null,
    imageUrl,
    bookCount: books.length,
    coverBookId: cover?.bookId ?? null,
    coverVersion: cover?.coverVersion ?? null,
    lastAddedAt: null,
  }
}

function choose(authorId: number) {
  chosenId.value = authorId
}
</script>

<template>
  <WidgetCard
    type="your-authors"
    :title="t('dashboard.widgets.yourAuthors.title')"
    :loading="loading && !data"
    :error="error && !data"
    :empty="author ? null : t('dashboard.widgets.yourAuthors.empty')"
    skeleton="covers"
    @retry="refresh"
  >
    <div v-if="author" class="flex min-h-0 flex-1 gap-4.5">
      <span class="h-39 w-31.5 shrink-0 overflow-hidden rounded-[10px]" :class="isLone ? '' : 'hidden @[428px]:block'">
        <AuthorPortrait :key="author.authorId" :author="author.portrait" :show-source-badge="false" />
      </span>

      <div class="flex min-w-0 flex-1 flex-col justify-between">
        <div v-if="!isLone" role="group" :aria-label="t('dashboard.widgets.yourAuthors.authors')" class="flex gap-1 @[290px]:gap-1.5">
          <button
            v-for="entry in authors"
            :key="entry.authorId"
            type="button"
            :title="entry.name"
            :aria-label="entry.name"
            :aria-pressed="entry.authorId === author.authorId"
            class="size-10.5 shrink-0 rounded-full border-2 p-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            :class="entry.authorId === author.authorId ? 'border-primary' : 'border-transparent hover:border-muted-foreground'"
            @click="choose(entry.authorId)"
          >
            <AuthorPortrait :author="entry.portrait" shape="circle" :show-source-badge="false" />
          </button>
        </div>

        <p class="flex items-baseline justify-between gap-3 text-[12.5px] leading-4.5 whitespace-nowrap text-muted-foreground">
          <RouterLink
            :to="{ name: 'author-detail', params: { id: author.authorId } }"
            :title="author.name"
            class="min-w-0 truncate rounded-sm text-[14.5px] font-[650] text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >{{ author.name }}</RouterLink
          >
          <i18n-t v-if="author.unreadCount > 0" keypath="dashboard.widgets.yourAuthors.unread" tag="span" scope="global">
            <template #unread
              ><b class="font-[650] text-foreground">{{ formatNumber(author.unreadCount) }}</b></template
            >
            <template #total>{{ formatNumber(author.bookCount) }}</template>
          </i18n-t>
          <span v-else>{{ t('dashboard.widgets.yourAuthors.allOpened', { count: author.bookCount }, author.bookCount) }}</span>
        </p>

        <ul ref="rowEl" class="flex" :style="{ gap: `${row.gap}px` }">
          <li v-for="book in books" :key="book.bookId" class="shrink-0" :style="{ width: `${row.width}px`, height: `${row.height}px` }">
            <RouterLink
              :to="bookLocation(book.bookId)"
              :title="book.title ?? undefined"
              :aria-label="book.title ?? t('dashboard.common.untitled')"
              class="relative block size-full rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <WidgetCover :book="book" mini class="size-full rounded-sm" />
              <span
                v-if="book.unread"
                class="absolute inset-x-1 bottom-1 grid h-4.5 place-items-center rounded-[3px] bg-primary text-[11px] font-[650] text-primary-foreground"
                >{{ t('dashboard.widgets.yourAuthors.unreadTag') }}</span
              >
              <WidgetBar v-else :progress="book.progress" on-cover class="absolute inset-x-1 bottom-1 h-1" />
            </RouterLink>
          </li>
        </ul>
      </div>
    </div>
  </WidgetCard>
</template>
