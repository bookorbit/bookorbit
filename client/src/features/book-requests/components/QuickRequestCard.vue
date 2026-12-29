<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleExclamationPoint,
  CircleQuestionMark,
  Library as LibraryIcon,
  LoaderCircle,
  Search,
  Users,
} from '@lucide/vue'
import { normalizeWorkToken, type BookRequestItem } from '@bookorbit/types'
import AppIcon from '@/components/AppIcon.vue'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { formatList } from '@/i18n/formatters'
import type { CandidateGroup } from '../composables/useCandidateGroups'
import { useQuickRequest } from '../composables/useQuickRequest'
import { requestMediaIcon } from '../requestMedia'
import type { RequestWork } from '../quickRequest'
import type { RequestChoice } from '../requestSetup'
import QuickRequestDetails from './QuickRequestDetails.vue'
import RequestCover from './RequestCover.vue'
import RequestFormatSwitch from './RequestFormatSwitch.vue'
import RequestLibraryPicker from './RequestLibraryPicker.vue'
import RequestPairCover from './RequestPairCover.vue'
import RequestRememberRow from './RequestRememberRow.vue'
import RequestSourceIcons from './RequestSourceIcons.vue'

/**
 * Requests one known book where it was found. Top to bottom it reads as the decision does: which
 * library, so which format; which book that is; the details that rarely change; send.
 *
 * Read once: the parent keys it by the book, so another book starts another card.
 */
const props = defineProps<{ work: RequestWork }>()
const emit = defineEmits<{
  cancel: []
  sent: [requests: BookRequestItem[]]
  /** The request is this person's to fulfil, and they chose to pick the release themselves. */
  pickRelease: [request: { requestId: number; searchIsbn: string | null | undefined }]
  /** Nothing offered here is the right book. */
  search: [choice: RequestChoice]
}>()

const { t } = useI18n()
const { libraries: allLibraries } = useLibraries()
const quick = useQuickRequest(props.work)
const {
  form,
  ready,
  step,
  match,
  choices,
  sharedTitle,
  changing,
  answered,
  interrupted,
  providerLabel,
  standing,
  ownedKinds,
  joinedLibrary,
  needsDestination,
  canSend,
  label,
  sending,
  failure,
  handleCoverSourceChange,
} = quick

const pair = computed(() => form.pairMode.value)

/** Asked for already, by this person or another. It is joined or followed as it is, so nothing about it is left to choose. */
const claimed = computed(() => standing.value === 'joinable' || standing.value === 'following')
const showsLibrary = computed(() => ready.value && !claimed.value && standing.value !== 'joins')
const joinedIcon = computed(() => allLibraries.value.find((library) => library.id === joinedLibrary.value?.id)?.icon ?? null)
const joinedCaption = computed(() => t(ownedKinds.value.includes('ebook') ? 'bookRequests.quick.joinsEbook' : 'bookRequests.quick.joinsAudiobook'))

const standingNote = computed(() => {
  if (step.value !== 'matched') return null
  if (standing.value === 'joinable') return { icon: Users, tone: 'text-info', text: t('bookRequests.search.alreadyRequested') }
  if (standing.value === 'following') return { icon: Check, tone: 'text-info', text: t('bookRequests.search.alreadyRequestedByYou') }
  if (standing.value === 'owned') return { icon: LibraryIcon, tone: 'text-success', text: t('bookRequests.search.alreadyInLibrary') }
  return null
})

const listTitle = computed(() => {
  if (!changing.value) return t('bookRequests.quick.whichBook')
  return sharedTitle.value
    ? t('bookRequests.quick.sameTitle', { count: choices.value.length, title: props.work.title })
    : t('bookRequests.quick.closest')
})
/** Rows name only the author while they all share the title above them. */
const titlesDiffer = computed(() => new Set(choices.value.map((group) => normalizeWorkToken(group.title))).size > 1 || !sharedTitle.value)
const interruptedText = computed(() =>
  interrupted.value.length && step.value !== 'looking' && step.value !== 'matched'
    ? t('bookRequests.search.sourcesUnavailable', { sources: formatList(interrupted.value) })
    : null,
)
const lookingText = computed(() => t('bookRequests.quick.answered', { count: answered.value.length }))
/** Nowhere to send it yet, so the button opens the choice that is missing instead of sitting there disabled. */
const asksLibrary = computed(() => ready.value && needsDestination.value)
const choosingLibrary = ref(false)
const buttonLabel = computed(() => {
  if (asksLibrary.value) return t('bookRequests.search.libraryChoose')
  return failure.value ? t('bookRequests.quick.tryAgain') : label.value
})
const offersFulfillment = computed(() => form.canChooseFulfillment.value && step.value === 'matched' && !claimed.value && !asksLibrary.value)

function agreement(group: CandidateGroup): string {
  return group.providers.length > 1
    ? t('bookRequests.quick.sitesAgree', { count: group.providers.length })
    : t('bookRequests.quick.oneSite', { site: providerLabel(group.providers[0]!) })
}
function facts(group: CandidateGroup): string {
  return [formatList(group.authors), group.publishedYear].filter(Boolean).join(' · ')
}
function rowTitle(group: CandidateGroup): string {
  return titlesDiffer.value ? group.title : formatList(group.authors) || group.title
}
function rowFacts(group: CandidateGroup): string {
  const year = group.publishedYear === null ? t('bookRequests.search.yearUnknown') : String(group.publishedYear)
  return titlesDiffer.value && group.authors.length ? `${formatList(group.authors)} · ${year}` : year
}

function openList() {
  quick.change()
}
function pick(group: CandidateGroup) {
  quick.pick(group)
}
function cancel() {
  emit('cancel')
}
function searchYourself() {
  emit('search', form.choice.value)
}
function getAutomatically() {
  form.setFulfillment('automatic')
}
function chooseRelease() {
  form.setFulfillment('choose_release')
}
async function send() {
  if (asksLibrary.value) {
    choosingLibrary.value = true
    return
  }
  const outcome = await quick.send()
  if (outcome?.kind === 'sent') emit('sent', outcome.requests)
  else if (outcome?.kind === 'pick') emit('pickRelease', outcome)
}
</script>

<template>
  <section
    class="overflow-hidden rounded-[14px] border border-border bg-card/80 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200"
    :aria-label="t('bookRequests.quick.label', { title: work.title })"
  >
    <div v-if="!ready" class="flex h-[58px] items-center gap-3 border-b border-border px-3" aria-hidden="true">
      <span class="size-[34px] rounded-[9px] bg-muted motion-safe:animate-pulse" />
      <span class="h-3.5 w-32 rounded-sm bg-muted motion-safe:animate-pulse" />
    </div>
    <div v-else-if="standing === 'joins'" class="flex h-[58px] items-center gap-3 border-b border-border px-3" data-testid="request-joins">
      <span class="flex size-[34px] shrink-0 items-center justify-center rounded-[9px] bg-muted">
        <AppIcon :icon="joinedIcon" :fallback="LibraryIcon" :size="17" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="truncate text-sm leading-5 font-semibold">{{ joinedLibrary?.name ?? t('bookRequests.search.alreadyInLibrary') }}</span>
        <span class="flex min-w-0 items-center gap-[5px] text-xs text-muted-foreground">
          <Check class="size-[13px] shrink-0 text-success" aria-hidden="true" /><span class="truncate">{{ joinedCaption }}</span>
        </span>
      </span>
    </div>
    <RequestLibraryPicker v-else-if="showsLibrary" v-model:open="choosingLibrary" :form="form" />

    <div class="flex flex-col gap-1.5 px-3 pt-3">
      <RequestFormatSwitch :form="form" :owned="ownedKinds" />
      <RequestRememberRow v-if="showsLibrary" :form="form" class="ms-1" />
    </div>

    <div v-if="step === 'looking'" role="status" class="flex min-h-[84px] items-center gap-3 p-3">
      <span class="flex w-14 shrink-0 justify-center" aria-hidden="true">
        <span
          class="flex items-center justify-center rounded-sm border border-border bg-muted text-muted-foreground motion-safe:animate-pulse"
          :class="form.choice.value === 'audiobook' ? 'size-14' : 'h-15 w-[43px]'"
        >
          <component :is="requestMediaIcon(form.mediaKind.value)" class="size-5" />
        </span>
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="text-sm leading-5 font-semibold">{{ t('bookRequests.quick.looking') }}</span>
        <span class="text-[13px] leading-[18px] text-muted-foreground">{{ lookingText }}</span>
        <span class="mt-0.5 flex h-4 items-center gap-[5px]" aria-hidden="true">
          <RequestSourceIcons :providers="answered" />
        </span>
      </span>
      <LoaderCircle class="me-1.5 size-[18px] shrink-0 text-primary motion-safe:animate-spin" aria-hidden="true" />
    </div>

    <div v-else-if="step === 'matched' && match" class="flex min-h-[84px] items-center gap-3 p-3" data-testid="request-match">
      <span class="flex w-14 shrink-0 justify-center">
        <RequestPairCover
          v-if="pair"
          :ebook-src="match.coverUrl"
          :ebook-fallbacks="match.coverUrls.slice(1)"
          :audio-src="match.audioCoverUrls[0] ?? null"
          :audio-fallbacks="match.audioCoverUrls.slice(1)"
          :source-key="match.key"
          class="h-15 w-[43px]"
          @source-change="handleCoverSourceChange"
        />
        <RequestCover
          v-else
          :src="match.coverUrl"
          :fallback-sources="match.coverUrls.slice(1)"
          :source-key="match.key"
          :media-kind="form.mediaKind.value"
          :class="form.mediaKind.value === 'audiobook' ? 'size-14' : 'h-15 w-[43px]'"
          @source-change="handleCoverSourceChange"
        />
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="line-clamp-2 text-sm leading-5 font-semibold">{{ match.title }}</span>
        <span class="truncate text-[13px] leading-[18px] text-muted-foreground">{{ facts(match) }}</span>
        <span
          class="mt-0.5 flex flex-wrap items-center gap-[5px] text-xs"
          :class="match.providers.length > 1 ? 'text-success' : 'text-muted-foreground'"
        >
          <CircleCheck v-if="match.providers.length > 1" class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="me-[3px]">{{ agreement(match) }}</span>
          <RequestSourceIcons :providers="match.providers" :label="providerLabel" />
        </span>
      </span>
      <button
        type="button"
        class="-me-2 inline-flex h-7 shrink-0 items-center rounded-full px-2.5 text-xs font-medium outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
        :aria-label="t('bookRequests.quick.changeLabel')"
        @click="openList"
      >
        {{ t('bookRequests.quick.change') }}
      </button>
    </div>

    <div v-else-if="step === 'choosing'" class="pt-3">
      <p class="flex gap-2 px-3.5" :class="changing ? 'text-xs font-medium text-muted-foreground' : 'text-[13px] leading-[18px]'" role="status">
        <CircleQuestionMark v-if="!changing" class="mt-px size-4 shrink-0 text-warning" aria-hidden="true" />{{ listTitle }}
      </p>
      <ul class="flex flex-col gap-0.5 p-1.5" :aria-label="listTitle">
        <li v-for="group in choices" :key="group.key">
          <button
            type="button"
            class="flex min-h-14 w-full items-center gap-3 rounded-[9px] py-1 ps-1.5 pe-2.5 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            :class="group.key === match?.key ? 'bg-primary/10' : 'hover:bg-accent'"
            :aria-pressed="group.key === match?.key"
            @click="pick(group)"
          >
            <span class="flex w-[42px] shrink-0 justify-center">
              <RequestCover
                :src="group.coverUrl"
                :fallback-sources="group.coverUrls.slice(1)"
                :source-key="group.key"
                :media-kind="form.mediaKind.value"
                :class="form.mediaKind.value === 'audiobook' ? 'size-[42px]' : 'h-[42px] w-[30px]'"
                :icon-size="15"
                @source-change="handleCoverSourceChange"
              />
            </span>
            <span class="flex min-w-0 flex-1 flex-col gap-px">
              <span class="truncate text-[13px] leading-[18px] font-semibold">{{ rowTitle(group) }}</span>
              <span class="flex min-w-0 items-center gap-[5px] text-xs text-muted-foreground">
                <span class="truncate">{{ rowFacts(group) }}</span>
                <span aria-hidden="true">·</span>
                <RequestSourceIcons :providers="group.providers" :label="providerLabel" />
              </span>
            </span>
            <span
              aria-hidden="true"
              class="size-[18px] shrink-0 rounded-full"
              :class="group.key === match?.key ? 'border-[5px] border-primary bg-primary-foreground' : 'border-[1.5px] border-muted-foreground'"
            />
          </button>
        </li>
      </ul>
      <p v-if="interruptedText" class="px-3.5 pb-3 text-xs text-muted-foreground">{{ interruptedText }}</p>
      <div class="flex min-h-[42px] items-center gap-[9px] border-t border-border px-3.5 text-[13px] text-muted-foreground">
        <Search class="size-[15px] shrink-0" aria-hidden="true" />
        <span>
          {{ t('bookRequests.quick.noneOfThese') }}
          <button
            type="button"
            class="rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            @click="searchYourself"
          >
            {{ t('bookRequests.quick.searchYourself') }}
          </button>
        </span>
      </div>
    </div>

    <div v-else role="status" class="flex min-h-[84px] items-center gap-3 p-3">
      <span
        class="flex size-14 shrink-0 items-center justify-center rounded-sm border border-dashed border-input text-muted-foreground"
        aria-hidden="true"
      >
        <Search class="size-5" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-0.5">
        <span class="text-sm leading-5 font-semibold">{{ t('bookRequests.search.noResultsTitle') }}</span>
        <i18n-t keypath="bookRequests.quick.nothing" tag="span" scope="global" class="text-[13px] leading-[18px] text-muted-foreground">
          <template #search>
            <button
              type="button"
              class="rounded-sm font-medium text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              @click="searchYourself"
            >
              {{ t('bookRequests.quick.searchInline') }}
            </button>
          </template>
        </i18n-t>
        <span v-if="interruptedText" class="pt-1 text-xs text-muted-foreground">{{ interruptedText }}</span>
      </span>
    </div>

    <div
      v-if="standingNote"
      role="status"
      class="flex min-h-11 items-center gap-[9px] border-t border-border px-3.5 py-2 text-[13px] leading-[18px]"
      :class="standingNote.tone"
    >
      <component :is="standingNote.icon" class="size-[15px] shrink-0" aria-hidden="true" />{{ standingNote.text }}
    </div>
    <QuickRequestDetails v-if="ready && step !== 'choosing' && !claimed" :form="form" :candidates="match?.candidates ?? []" />

    <div
      v-if="failure"
      role="alert"
      class="flex gap-[9px] border-t border-border bg-destructive/8 px-3.5 py-3 text-[13px] leading-[18px] text-destructive"
    >
      <CircleExclamationPoint class="mt-px size-4 shrink-0" aria-hidden="true" />{{ failure }}
    </div>

    <div class="flex gap-2 border-t border-border p-3">
      <Button variant="outline" class="h-11 px-4" @click="cancel">{{ t('common.cancel') }}</Button>
      <div class="flex min-w-0 flex-1">
        <Button
          class="h-11 min-w-0 flex-1 px-3 text-[15px]"
          :class="offersFulfillment ? 'rounded-e-none' : ''"
          :disabled="!canSend && !asksLibrary"
          @click="send"
        >
          <LoaderCircle v-if="sending" class="motion-safe:animate-spin" aria-hidden="true" />
          <span class="truncate">{{ buttonLabel }}</span>
        </Button>
        <DropdownMenu v-if="offersFulfillment">
          <DropdownMenuTrigger as-child>
            <Button
              class="h-11 w-10 rounded-s-none border-s border-primary-foreground/20 px-0"
              :disabled="sending"
              :aria-label="t('bookRequests.quick.moreWays')"
            >
              <ChevronDown aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" class="w-66 rounded-[10px] bg-card p-[5px]">
            <DropdownMenuItem
              role="menuitemradio"
              :aria-checked="!form.choosesRelease.value"
              class="min-h-12 rounded-[7px] px-2.5"
              :class="form.choosesRelease.value ? '' : 'bg-muted'"
              @select="getAutomatically"
            >
              <span class="flex flex-1 flex-col">
                <span class="font-medium">{{ t('bookRequests.search.getAutomatically') }}</span>
                <span class="text-xs text-muted-foreground">{{ t('bookRequests.quick.getAutomaticallyHint') }}</span>
              </span>
              <Check v-if="!form.choosesRelease.value" class="size-4 text-primary" aria-hidden="true" />
            </DropdownMenuItem>
            <DropdownMenuItem
              role="menuitemradio"
              :aria-checked="form.choosesRelease.value"
              class="min-h-12 rounded-[7px] px-2.5"
              :class="form.choosesRelease.value ? 'bg-muted' : ''"
              @select="chooseRelease"
            >
              <span class="flex flex-1 flex-col">
                <span class="font-medium">{{ t('bookRequests.search.fulfillmentChooseRelease') }}</span>
                <span class="text-xs text-muted-foreground">{{ t('bookRequests.quick.chooseReleaseHint') }}</span>
              </span>
              <Check v-if="form.choosesRelease.value" class="size-4 text-primary" aria-hidden="true" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  </section>
</template>
