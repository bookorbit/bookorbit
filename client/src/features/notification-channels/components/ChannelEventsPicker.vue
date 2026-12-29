<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Bell, BellOff, ChevronDown, TriangleAlert } from '@lucide/vue'
import {
  CHANNEL_REQUEST_EVENTS,
  NotificationLevel,
  availableLevelsForCategory,
  channelLevel,
  type ChannelEvents,
  type ChannelOffer,
  type ChannelPreset,
  type ChannelRequestEvent,
} from '@bookorbit/types'

import { handleRadioGroupKeydown } from '@/lib/roving-index'
import {
  chosenPreset,
  listedRequestEvents,
  newBooksLevel,
  offerIcon,
  presetChoices,
  presetEvents,
  requestLevel,
  withLevel,
  withNewBooks,
  withRequestEvent,
  withRequestLevel,
  type ChannelEventScope,
} from '../lib/channel-events'
import ChannelLibraryPicker from './ChannelLibraryPicker.vue'

/** Which events a channel sends: a preset to start from, and every group of events below it. */
const props = defineProps<{
  modelValue: ChannelEvents
  scope: ChannelEventScope
}>()
const emit = defineEmits<{ 'update:modelValue': [events: ChannelEvents] }>()

const { t } = useI18n()

const LEVEL_ICONS = { off: BellOff, problems: TriangleAlert, all: Bell } as const
const REQUEST_LEVELS = [NotificationLevel.Off, NotificationLevel.Problems, NotificationLevel.All] as const
const NEW_BOOKS_LEVELS = [NotificationLevel.Off, NotificationLevel.All] as const

const listId = useId()
const open = ref(false)
/** Which libraries it was before "Off", so that "All" finds them again. */
const libraries = ref<'all' | number[] | null>(null)
watch(
  () => props.modelValue.newBooks,
  (newBooks) => {
    if (newBooks !== 'off') libraries.value = newBooks
  },
  { immediate: true },
)
const presets = computed(() => presetChoices(props.scope))
const pickedPreset = computed(() => chosenPreset(props.modelValue, props.scope))
const chosen = computed(() => listedRequestEvents(props.modelValue, props.scope))
const requestLabel = computed(() =>
  chosen.value.length === 0
    ? t('notificationChannels.events.noRequests')
    : t('notificationChannels.events.requestCount', { chosen: chosen.value.length, count: CHANNEL_REQUEST_EVENTS.length }),
)

function offerLabel(offer: ChannelOffer): string {
  if (offer === 'newBooks') return t('notificationChannels.events.newBooks')
  if (offer !== 'bookRequests') return t(`notifications.preferences.categories.${offer}.label`)
  return t(props.scope.everyRequest ? 'notificationChannels.events.requests' : 'notificationChannels.events.myRequests')
}
/** The first preset is named after requests, which are only one's own for most readers. */
function presetLabel(preset: ChannelPreset): string {
  const own = preset === 'requests_and_problems' && !props.scope.everyRequest
  return t(`notificationChannels.events.preset.${own ? 'my_requests_and_problems' : preset}`)
}
function levelLabel(level: NotificationLevel): string {
  return t(`notifications.preferences.levels.${level}.short`)
}
function levelsFor(offer: ChannelOffer): readonly NotificationLevel[] {
  if (offer === 'newBooks') return NEW_BOOKS_LEVELS
  return offer === 'bookRequests' ? REQUEST_LEVELS : availableLevelsForCategory(offer)
}
/** Null when no level stands for what was chosen, which was then chosen with more rights than now. */
function levelOf(offer: ChannelOffer): NotificationLevel | null {
  if (offer === 'newBooks') return newBooksLevel(props.modelValue)
  return offer === 'bookRequests' ? requestLevel(props.modelValue, props.scope) : channelLevel(props.modelValue, offer)
}
/** A radio group has one tab stop: the choice, or the first one when there is none. */
function levelTabStop(offer: ChannelOffer, level: NotificationLevel, index: number): number {
  const picked = levelOf(offer)
  return picked === level || (picked === null && index === 0) ? 0 : -1
}
function presetTabStop(preset: ChannelPreset, index: number): number {
  const picked = presets.value.includes(pickedPreset.value)
  return pickedPreset.value === preset || (!picked && index === 0) ? 0 : -1
}

function handlePreset(preset: ChannelPreset) {
  emit('update:modelValue', presetEvents(preset, props.scope))
}
function handleLevel(offer: ChannelOffer, level: NotificationLevel) {
  const { modelValue, scope } = props
  if (offer === 'newBooks') {
    if (level === newBooksLevel(modelValue)) return
    const chosenBefore = libraries.value ?? (scope.libraryIds ? [...scope.libraryIds] : 'all')
    emit('update:modelValue', withNewBooks(modelValue, scope, level === 'off' ? 'off' : chosenBefore))
    return
  }
  emit('update:modelValue', offer === 'bookRequests' ? withRequestLevel(modelValue, scope, level) : withLevel(modelValue, scope, offer, level))
}
function handleLibraries(value: 'all' | number[]) {
  emit('update:modelValue', withNewBooks(props.modelValue, props.scope, value))
}
function handleRequestEvent(requestEvent: ChannelRequestEvent, event: Event) {
  emit('update:modelValue', withRequestEvent(props.modelValue, props.scope, requestEvent, (event.target as HTMLInputElement).checked))
}
function handleToggleOpen() {
  open.value = !open.value
}
</script>

<template>
  <div class="@container flex flex-col gap-4">
    <div
      v-if="presets.length > 1"
      role="radiogroup"
      :aria-label="t('notificationChannels.events.presets')"
      class="flex max-w-full flex-wrap gap-1.5 self-start"
      @keydown="handleRadioGroupKeydown"
    >
      <button
        v-for="(preset, index) in presets"
        :key="preset"
        type="button"
        role="radio"
        :aria-checked="pickedPreset === preset"
        :tabindex="presetTabStop(preset, index)"
        class="inline-flex min-h-[30px] items-center rounded-full border px-[11px] text-start text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :class="
          pickedPreset === preset ? 'border-primary/55 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground'
        "
        @click="handlePreset(preset)"
      >
        {{ presetLabel(preset) }}
      </button>
    </div>

    <div class="overflow-hidden rounded-lg border border-border bg-card shadow-xs">
      <div
        v-for="(group, index) in scope.groups"
        :key="group.id"
        role="group"
        :aria-labelledby="`${listId}-${group.id}`"
        :class="index > 0 ? 'border-t border-border' : ''"
      >
        <p
          :id="`${listId}-${group.id}`"
          class="bg-foreground/[0.03] px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.07em] uppercase text-muted-foreground"
        >
          {{ t(`notificationChannels.events.groups.${group.id}`) }}
        </p>
        <div class="divide-y divide-border border-t border-border">
          <template v-for="offer in group.offers" :key="offer">
            <!-- The choice moves below the name where a language needs more room than a phone has. -->
            <div
              class="flex min-h-[60px] flex-wrap items-center justify-between gap-2 px-3 py-1.5 @lg:min-h-[41px] @lg:flex-nowrap @lg:gap-3 @lg:px-3.5 @lg:py-0.5"
            >
              <span class="flex min-w-0 flex-[1_1_7rem] items-center gap-2.5 text-[13.5px] leading-[17px] font-medium text-foreground">
                <component :is="offerIcon(offer)" :size="15" class="shrink-0 text-muted-foreground" aria-hidden="true" />
                <span class="flex min-w-0 flex-1 flex-col items-start gap-0.5 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-3">
                  <span :id="`${listId}-${offer}`" class="min-w-0 [overflow-wrap:anywhere] hyphens-auto [hyphenate-limit-chars:11_4_4]">{{
                    offerLabel(offer)
                  }}</span>
                  <ChannelLibraryPicker
                    v-if="offer === 'newBooks' && scope.kind === 'shared' && modelValue.newBooks !== 'off'"
                    :model-value="modelValue.newBooks"
                    :label="offerLabel(offer)"
                    :limited="scope.libraryIds !== null"
                    @update:model-value="handleLibraries"
                  />
                </span>
              </span>

              <button
                v-if="offer === 'bookRequests' && scope.everyRequest"
                type="button"
                :aria-expanded="open"
                :aria-controls="`${listId}-requests`"
                :aria-label="`${offerLabel(offer)}: ${requestLabel}`"
                class="ms-auto inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-input bg-muted px-2.5 text-xs font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                @click="handleToggleOpen"
              >
                {{ requestLabel }}
                <ChevronDown
                  :size="13"
                  class="shrink-0 transition-transform motion-reduce:transition-none"
                  :class="open ? 'rotate-180' : ''"
                  aria-hidden="true"
                />
              </button>

              <div
                v-else
                role="radiogroup"
                :aria-labelledby="`${listId}-${offer}`"
                class="ms-auto inline-flex shrink-0 gap-0.5 rounded-md border border-input bg-muted p-0.5"
                @keydown="handleRadioGroupKeydown"
              >
                <button
                  v-for="(level, levelIndex) in levelsFor(offer)"
                  :key="level"
                  type="button"
                  role="radio"
                  :aria-checked="levelOf(offer) === level"
                  :aria-label="levelLabel(level)"
                  :tabindex="levelTabStop(offer, level, levelIndex)"
                  class="inline-flex h-6 items-center gap-1.5 rounded-xs px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  :class="levelOf(offer) === level ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'"
                  @click="handleLevel(offer, level)"
                >
                  <component :is="LEVEL_ICONS[level]" :size="13" class="shrink-0" aria-hidden="true" />
                  <!-- The bold copy keeps its place, so the row does not move when another level is chosen. -->
                  <span class="grid max-[359px]:sr-only">
                    <span class="invisible col-start-1 row-start-1 font-semibold" aria-hidden="true">{{ levelLabel(level) }}</span>
                    <span class="col-start-1 row-start-1 text-center" :class="levelOf(offer) === level ? 'font-semibold' : 'font-medium'">
                      {{ levelLabel(level) }}
                    </span>
                  </span>
                </button>
              </div>
            </div>

            <div
              v-if="offer === 'bookRequests' && scope.everyRequest && open"
              :id="`${listId}-requests`"
              role="group"
              :aria-labelledby="`${listId}-${offer}`"
              class="grid grid-cols-1 gap-y-3 bg-foreground/[0.025] px-3 py-3.5 ps-[37px] @lg:grid-cols-2 @lg:gap-x-6 @lg:px-3.5 @lg:ps-[39px]"
            >
              <label
                v-for="requestEvent in CHANNEL_REQUEST_EVENTS"
                :key="requestEvent"
                class="flex min-w-0 cursor-pointer items-center gap-2.5 text-[13px] text-foreground"
              >
                <input
                  type="checkbox"
                  class="size-4 shrink-0 cursor-pointer rounded-xs border-input accent-primary"
                  :checked="chosen.includes(requestEvent)"
                  @change="handleRequestEvent(requestEvent, $event)"
                />
                <span class="min-w-0">{{ t(`notificationChannels.events.requestEvents.${requestEvent}`) }}</span>
              </label>
            </div>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>
