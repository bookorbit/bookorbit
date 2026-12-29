<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  BookCheck,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  Calendar,
  ChevronDown,
  Clock,
  Compass,
  ExternalLink,
  EyeOff,
  ListX,
  Mic,
  Sparkles,
  Star,
  UserX,
} from '@lucide/vue'
import type { BookRequestItem, DiscoverReason, DiscoverSiteRating, DiscoverSuggestion, DiscoverySource } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { useAuth } from '@/features/auth/composables/useAuth'
import QuickRequestCard from '@/features/book-requests/components/QuickRequestCard.vue'
import RequestCover from '@/features/book-requests/components/RequestCover.vue'
import RequestedCard from '@/features/book-requests/components/RequestedCard.vue'
import { releaseSearchQuery } from '@/features/book-requests/composables/useRequestSender'
import type { FollowedRequest } from '@/features/book-requests/followedRequest'
import type { RequestWork } from '@/features/book-requests/quickRequest'
import type { RequestChoice } from '@/features/book-requests/requestSetup'
import { formatCompactNumber, formatDate, formatList, formatNumber } from '@/i18n/formatters'
import { useDiscoveryMarks } from '../composables/useDiscoveryMarks'
import { splitBlurb } from '../lib/blurb'
import { suggestedLibraryId, suggestedMedium } from '../lib/request'
import { seedQuery } from '../lib/seeds'
import { providerIconPath } from '@/features/book/lib/provider-icons'
import { discoverySiteRatings, knownLinks, sourceLabelKey } from '../lib/sources'

const props = withDefaults(
  defineProps<{
    item: DiscoverSuggestion | null
    canRequest: boolean
    /** The reader's own requests for this book, at most one per format. */
    requests?: FollowedRequest[]
  }>(),
  { requests: () => [] },
)
const emit = defineEmits<{ close: []; requested: [item: DiscoverSuggestion, made: BookRequestItem[]] }>()
const { t } = useI18n()
const router = useRouter()
const { user } = useAuth()
const { hide, mute, isSaved, toggleSaved, setAsideSeed } = useDiscoveryMarks()

const notForYouOpen = ref(false)
const requesting = ref(false)
const justSent = ref(false)
const actions = useTemplateRef<HTMLElement>('actions')
watch(
  () => props.item?.workKey,
  () => {
    notForYouOpen.value = false
    requesting.value = false
    justSent.value = false
  },
)

const links = computed(() => (props.item ? knownLinks(props.item.links) : []))
const siteRatings = computed(() => (props.item ? discoverySiteRatings(props.item) : []))
const factColumns = computed(() => ({ gridTemplateColumns: `repeat(${siteRatings.value.length + 1}, minmax(0, 1fr))` }))
const saved = computed(() => !!props.item && isSaved(props.item))
const portrait = computed(() => props.item?.coverShape === 'portrait')
const author = computed(() => props.item?.authors[0])
const series = computed(() => {
  const item = props.item
  if (!item?.seriesName) return ''
  return item.seriesIndex ? t('discover.seriesBook', { series: item.seriesName, index: item.seriesIndex }) : item.seriesName
})
const blurb = computed(() => (props.item?.description ? splitBlurb(props.item.description) : null))
const listening = computed(() => {
  const seconds = props.item?.durationSeconds
  if (!seconds) return null
  const minutes = Math.round(seconds / 60)
  return minutes < 60
    ? t('discover.sheet.minutes', { minutes })
    : t('discover.sheet.hoursMinutes', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
})
const release = computed(() => {
  const [year, month, day] = (props.item?.releaseDate ?? '').split('-').map(Number)
  if (!year || !month || !day) return null
  const date = new Date(year, month - 1, day)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return {
    upcoming: date > today,
    date: formatDate(date, { month: 'short', day: 'numeric', year: 'numeric' }),
  }
})

function handleOpen(open: boolean) {
  if (!open) emit('close')
}

const score = (rating: number) => formatNumber(rating, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const siteName = (source: DiscoverySource) => t(sourceLabelKey(source))
const ratingCount = (count: number, short: boolean) =>
  t('discover.sheet.ratingCount', { n: count, count: short ? formatCompactNumber(count) : formatNumber(count) })

function ratingLabel(entry: DiscoverSiteRating) {
  const label = t('discover.ratingOn', { score: score(entry.rating), source: siteName(entry.source) })
  return entry.count ? `${label}, ${ratingCount(entry.count, false)}` : label
}

function reasonKey(reason: DiscoverReason) {
  if (reason.kind === 'favorite') return 'discover.favorite'
  if (reason.kind === 'finished') return 'discover.finished'
  return 'discover.owned'
}

/** One format asked for leaves the other to ask for; both leaves nothing. */
const canRequestMore = computed(() => props.canRequest && !justSent.value && props.requests.length < 2)
const work = computed<RequestWork | null>(() => {
  const item = props.item
  if (!item) return null
  const asked = props.requests[0]?.mediaKind
  return {
    title: item.title,
    authors: item.authors,
    libraryId: suggestedLibraryId(item),
    choice: asked ? (asked === 'ebook' ? 'audiobook' : 'ebook') : suggestedMedium(item),
    choiceGiven: asked !== undefined,
  }
})

/** The pressed button is gone once the card opens or closes, so focus stays with what replaced it. */
async function settleFocus() {
  await nextTick()
  if (!document.activeElement || document.activeElement === document.body) actions.value?.focus({ preventScroll: true })
}

function startRequest() {
  if (!props.canRequest) return
  requesting.value = true
  void settleFocus()
}

function cancelRequest() {
  requesting.value = false
  void settleFocus()
}

function handleSent(made: BookRequestItem[]) {
  if (props.item) emit('requested', props.item, made)
  requesting.value = false
  justSent.value = true
  void settleFocus()
}

async function pickRelease({ requestId, searchIsbn }: { requestId: number; searchIsbn: string | null | undefined }) {
  emit('close')
  await router.push({ name: 'book-request-releases', params: { id: requestId }, query: { tab: 'mine', ...releaseSearchQuery(searchIsbn) } })
}

async function viewRequest(requestId: number) {
  emit('close')
  await router.push({ name: 'book-request-detail', params: { id: requestId }, query: { tab: 'mine' } })
}

async function openBook(bookId: number) {
  emit('close')
  await router.push({ name: 'book-detail', params: { bookId } })
}

/** Hands the book to the request page, for when nothing the card found is the right one. */
async function searchForBook(choice: RequestChoice) {
  const item = props.item
  if (!item || !user.value) return
  emit('close')
  await router.push({
    name: 'book-requests',
    query: { tab: 'search' },
    state: { discoverRequest: { userId: user.value.id, title: item.title, author: item.authors[0] ?? '', choice } },
  })
}

function toggleSave() {
  if (props.item) void toggleSaved(props.item)
}

/** Starts a Discover page from this book, by the site it was first found on. */
async function moreLikeThis() {
  const item = props.item
  const link = links.value[0]
  if (!item || !link) return
  emit('close')
  await router.push({
    name: 'discover',
    query: seedQuery({ kind: 'like', source: link.source, id: link.id, title: item.title, ...(item.authors[0] ? { author: item.authors[0] } : {}) }),
  })
}

function setAside(reason: DiscoverReason) {
  void setAsideSeed(reason)
}

function toggleNotForYou() {
  notForYouOpen.value = !notForYouOpen.value
}

function markRead() {
  if (!props.item) return
  emit('close')
  void hide(props.item, 'read')
}
function muteAuthor() {
  if (!author.value) return
  emit('close')
  void mute('author', author.value)
}
function muteSeries() {
  if (!props.item?.seriesName) return
  emit('close')
  void mute('series', props.item.seriesName)
}
</script>

<template>
  <Sheet :open="!!item" @update:open="handleOpen">
    <SheetContent v-if="item" class="w-full gap-0 overflow-y-auto sm:max-w-[480px]">
      <div class="relative">
        <div v-if="item.coverUrl" aria-hidden="true" class="pointer-events-none absolute inset-x-0 top-0 h-[330px] overflow-hidden">
          <img
            :src="item.coverUrl"
            alt=""
            class="absolute -start-[20%] -top-[30%] h-[160%] w-[140%] max-w-none object-cover opacity-55 blur-[48px] saturate-[1.3]"
          />
          <div class="absolute inset-0 bg-linear-to-b from-background/10 via-background/60 via-55% to-background" />
        </div>
        <div class="relative flex flex-col gap-5 px-5 pt-14 pb-7 text-sm text-foreground sm:px-6">
          <SheetHeader class="items-center gap-3.5 p-0 text-center">
            <RequestCover
              :src="item.coverUrl"
              :media-kind="portrait ? 'ebook' : 'audiobook'"
              class="rounded-md shadow-[0_16px_40px_rgb(0_0_0/0.6)]"
              :class="portrait ? 'aspect-[2/3] w-29 sm:w-33' : 'aspect-square w-39 sm:w-44'"
            />
            <div class="flex flex-col gap-1">
              <SheetTitle class="text-[22px] leading-tight font-semibold">{{ item.title }}</SheetTitle>
              <SheetDescription>{{ formatList(item.authors) }}</SheetDescription>
              <p v-if="series" class="text-sm text-muted-foreground" data-testid="discover-sheet-series">{{ series }}</p>
            </div>
          </SheetHeader>

          <ul
            class="grid divide-x divide-border rounded-xl border border-border bg-card/80 rtl:divide-x-reverse"
            :style="factColumns"
            data-testid="discover-sheet-facts"
          >
            <li
              v-for="entry in siteRatings"
              :key="entry.source"
              class="flex min-w-0 flex-col items-center gap-0.5 px-1 py-2.5"
              data-testid="discover-sheet-rating"
            >
              <span class="flex items-center gap-1.5 text-base font-semibold" aria-hidden="true">
                <img :src="providerIconPath(entry.source)" class="size-4" alt="" />{{ score(entry.rating)
                }}<Star class="size-3.5 fill-current text-warning" />
              </span>
              <span v-if="entry.count" class="text-xs text-muted-foreground" aria-hidden="true">
                <span class="sm:hidden">{{ ratingCount(entry.count, true) }}</span>
                <span class="hidden sm:inline">{{ ratingCount(entry.count, false) }}</span>
              </span>
              <span class="sr-only">{{ ratingLabel(entry) }}</span>
            </li>
            <li class="flex min-w-0 flex-col items-center gap-0.5 px-1 py-2.5">
              <span class="flex items-center gap-1.5 text-base font-semibold">
                <Clock v-if="listening" class="size-4 text-muted-foreground" aria-hidden="true" />
                <BookOpen v-else class="size-4 text-muted-foreground" aria-hidden="true" />{{ listening ?? t('discover.sheet.book') }}
              </span>
              <span class="text-xs text-muted-foreground">{{ listening ? t('discover.sheet.listeningTime') : t('discover.sheet.format') }}</span>
            </li>
          </ul>

          <div ref="actions" tabindex="-1" class="flex flex-col gap-2 outline-none">
            <QuickRequestCard
              v-if="requesting && work"
              :key="item.workKey"
              :work="work"
              @cancel="cancelRequest"
              @sent="handleSent"
              @pick-release="pickRelease"
              @search="searchForBook"
            />
            <template v-else>
              <RequestedCard v-if="requests.length" :requests="requests" @view="viewRequest" @open-book="openBook" />
              <Button
                v-if="canRequestMore"
                :variant="requests.length ? 'outline' : 'default'"
                class="w-full"
                :class="requests.length ? 'h-10' : 'h-11 text-[15px]'"
                @click="startRequest"
              >
                {{ t(requests.length ? 'bookRequests.quick.requestOther' : 'bookRequests.search.request') }}
              </Button>
            </template>
            <div class="grid gap-2" :class="links.length ? 'grid-cols-2' : 'grid-cols-1'">
              <Button variant="outline" class="h-10" :aria-pressed="saved" @click="toggleSave">
                <BookmarkCheck v-if="saved" class="size-4 text-primary" aria-hidden="true" /><Bookmark v-else class="size-4" aria-hidden="true" />{{
                  saved ? t('discover.saved') : t('discover.save')
                }}
              </Button>
              <Button v-if="links.length" variant="outline" class="h-10" @click="moreLikeThis">
                <Sparkles class="size-4" aria-hidden="true" />{{ t('discover.moreLikeThis') }}
              </Button>
            </div>
          </div>

          <ul v-if="item.reasons.length" class="flex flex-col gap-2" :aria-label="t('discover.why')">
            <li
              v-for="reason in item.reasons"
              :key="reason.bookId"
              class="flex items-center gap-2 rounded-3xl bg-card py-1.5 ps-3 pe-1.5 text-[13px] text-muted-foreground"
            >
              <Compass class="size-4 shrink-0 text-primary" aria-hidden="true" />
              <i18n-t :keypath="reasonKey(reason)" tag="span" scope="global" class="min-w-0 flex-1 py-1">
                <template #title>
                  <span class="font-medium text-foreground">{{ reason.title }}</span>
                </template>
              </i18n-t>
              <Button
                variant="ghost"
                size="sm"
                class="h-7 shrink-0 rounded-full px-2.5 text-xs text-foreground hover:text-primary"
                :aria-label="t('discover.setAsideLabel', { title: reason.title })"
                @click="setAside(reason)"
                >{{ t('discover.setAside') }}</Button
              >
            </li>
          </ul>

          <div v-if="blurb" class="flex flex-col gap-1.5">
            <p
              v-if="blurb.tagline"
              class="text-[11px] leading-normal font-semibold tracking-wide text-muted-foreground"
              data-testid="discover-sheet-tagline"
            >
              {{ blurb.tagline }}
            </p>
            <p class="leading-relaxed break-words whitespace-pre-line">{{ blurb.body }}</p>
            <a
              v-if="links[0]"
              :href="links[0].url"
              target="_blank"
              rel="noopener noreferrer"
              class="mt-0.5 inline-flex w-fit items-center gap-1 rounded-sm text-[13px] text-primary outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >{{ t('discover.sheet.readMoreOn', { source: siteName(links[0].source) }) }}<ExternalLink class="size-3.5" aria-hidden="true"
            /></a>
          </div>

          <div v-if="item.narrators.length || release" class="flex flex-col gap-1.5 text-[13px] text-muted-foreground">
            <p v-if="item.narrators.length" class="flex gap-2">
              <Mic class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <i18n-t keypath="discover.narrators" tag="span" scope="global">
                <template #names>
                  <span class="text-foreground">{{ formatList(item.narrators) }}</span>
                </template>
              </i18n-t>
            </p>
            <p v-if="release" class="flex items-center gap-2" data-testid="discover-sheet-release">
              <Calendar class="size-3.5 shrink-0" aria-hidden="true" />
              <i18n-t :keypath="release.upcoming ? 'discover.sheet.comingOut' : 'discover.sheet.released'" tag="span" scope="global">
                <template #date>
                  <span class="text-foreground">{{ release.date }}</span>
                </template>
              </i18n-t>
            </p>
          </div>

          <div v-if="links.length" class="flex flex-wrap gap-2">
            <Button v-for="link in links" :key="link.source" variant="outline" size="sm" as-child>
              <a :href="link.url" target="_blank" rel="noopener noreferrer" :aria-label="t('discover.viewOn', { source: siteName(link.source) })"
                ><img :src="providerIconPath(link.source)" class="size-4" alt="" />{{ siteName(link.source)
                }}<ExternalLink class="size-3.5 text-muted-foreground" aria-hidden="true"
              /></a>
            </Button>
          </div>

          <section class="border-t border-border pt-4">
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md text-[13px] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              :aria-expanded="notForYouOpen"
              aria-controls="discover-not-for-you"
              @click="toggleNotForYou"
            >
              <EyeOff class="size-4 text-muted-foreground" aria-hidden="true" />
              <span class="flex-1 text-start">{{ t('discover.notForYou') }}</span>
              <ChevronDown
                class="size-4 text-muted-foreground transition-transform motion-reduce:transition-none"
                :class="notForYouOpen && 'rotate-180'"
                aria-hidden="true"
              />
            </button>
            <div v-if="notForYouOpen" id="discover-not-for-you" class="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" size="sm" @click="markRead"
                ><BookCheck class="size-4" aria-hidden="true" />{{ t('discover.alreadyRead') }}</Button
              >
              <Button v-if="author" variant="outline" size="sm" @click="muteAuthor">
                <UserX class="size-4" aria-hidden="true" />{{ t('discover.muteAuthor', { name: author }) }}
              </Button>
              <Button v-if="item.seriesName" variant="outline" size="sm" @click="muteSeries">
                <ListX class="size-4" aria-hidden="true" />{{ t('discover.muteSeries') }}
              </Button>
            </div>
          </section>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
