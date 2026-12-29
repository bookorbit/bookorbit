<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Search } from '@lucide/vue'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useLibraries } from '@/features/library/composables/useLibraries'

/** The libraries a shared channel hears of new books in: all of them, also those added later, or the chosen ones. */
const props = defineProps<{
  modelValue: 'all' | number[]
  /** What the choice is about, for a screen reader. */
  label: string
  /** Whoever picks does not see every library, and can only give the channel their own. */
  limited: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [value: 'all' | number[]] }>()

const { t, locale } = useI18n()
const { libraries, loaded, error, fetchLibraries } = useLibraries()

/** Fewer can be seen at once. */
const SEARCH_FROM = 9

const query = ref('')
const chosen = computed(() => (props.modelValue === 'all' ? [] : props.modelValue))
const sorted = computed(() => [...libraries.value].sort((a, b) => a.name.localeCompare(b.name, locale.value, { sensitivity: 'base', numeric: true })))
const shown = computed(() => {
  const wanted = query.value.trim().toLocaleLowerCase(locale.value)
  return wanted ? sorted.value.filter(({ name }) => name.toLocaleLowerCase(locale.value).includes(wanted)) : sorted.value
})
/** Somebody else chose them. They keep their row after they were left out, so that this can be taken back. */
const chosenBefore = [...chosen.value]
const unseen = computed(() => (loaded.value ? chosenBefore.filter((id) => !libraries.value.some((library) => library.id === id)) : []))
const isUnseenChosen = computed(() => unseen.value.some(isChosen))
/** A choice with libraries they do not see can only become smaller. */
const isAdding = (ids: number[]) => ids.some((id) => !chosenBefore.includes(id))
const onlyLess = computed(() => props.limited && isUnseenChosen.value)
const isUnseenLocked = computed(() => props.limited && !isUnseenChosen.value && isAdding(chosen.value))

const summary = computed(() => {
  if (props.modelValue === 'all') return t('notificationChannels.events.libraries.all')
  const only = chosen.value.length === 1 ? libraries.value.find(({ id }) => id === chosen.value[0]) : undefined
  return only?.name ?? t('notificationChannels.events.libraries.count', { count: chosen.value.length })
})

onMounted(() => void fetchLibraries())

function isChosen(id: number): boolean {
  return chosen.value.includes(id)
}
/** The last one stays checked: a channel that hears of none is set to "Off", and one that hears of all to "All libraries". */
function choose(event: Event, ids: number[]) {
  if (ids.length > 0) emit('update:modelValue', ids)
  else (event.target as HTMLInputElement).checked = true
}
function handleOpen(open: boolean) {
  if (!open) return
  query.value = ''
  void fetchLibraries()
}
function handleAll(event: Event) {
  // Only choosing a library ends it, so the box stays checked.
  ;(event.target as HTMLInputElement).checked = true
  emit('update:modelValue', 'all')
}
function handleLibrary(event: Event, id: number) {
  choose(event, isChosen(id) ? chosen.value.filter((other) => other !== id) : [...chosen.value, id])
}
function handleUnseen(event: Event) {
  const others = chosen.value.filter((id) => !unseen.value.includes(id))
  choose(event, isUnseenChosen.value ? others : [...others, ...unseen.value])
}
</script>

<template>
  <Popover @update:open="handleOpen">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="-mx-1 inline-flex min-h-6 max-w-full min-w-0 items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @lg:mx-0 @lg:h-7 @lg:max-w-44 @lg:gap-1.5 @lg:border @lg:border-input @lg:px-2.5 @lg:text-foreground"
        :aria-label="`${label}: ${summary}`"
        data-testid="channel-libraries"
      >
        <span class="min-w-0 truncate">{{ summary }}</span>
        <ChevronDown :size="13" class="shrink-0" aria-hidden="true" />
      </button>
    </PopoverTrigger>
    <PopoverContent
      align="end"
      :side-offset="6"
      :collision-padding="12"
      class="w-72 max-w-[calc(100vw-2rem)] rounded-[10px] p-0 text-[13px]"
      :aria-label="label"
    >
      <div role="group" :aria-label="label" class="flex max-h-[min(22rem,var(--reka-popover-content-available-height))] flex-col">
        <label v-if="!limited" class="flex min-h-10 shrink-0 cursor-pointer items-center gap-2.5 px-3.5 font-medium">
          <input
            type="checkbox"
            class="size-4 shrink-0 cursor-pointer rounded-xs border-input accent-primary"
            :checked="modelValue === 'all'"
            @change="handleAll"
          />
          {{ t('notificationChannels.events.libraries.all') }}
        </label>
        <div v-if="sorted.length >= SEARCH_FROM" class="relative shrink-0 border-t border-border first:border-t-0">
          <Search :size="14" class="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            v-model="query"
            type="search"
            class="h-10 w-full bg-transparent ps-9 pe-3 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            :placeholder="t('notificationChannels.events.libraries.search')"
            :aria-label="t('notificationChannels.events.libraries.search')"
          />
        </div>
        <div class="min-h-0 overflow-y-auto border-t border-border py-1 first:border-t-0">
          <p v-if="!loaded" role="status" class="px-3.5 py-2 text-muted-foreground">
            {{ t(`notificationChannels.events.libraries.${error ? 'failed' : 'loading'}`) }}
          </p>
          <p v-else-if="shown.length === 0 && query" role="status" class="px-3.5 py-2 text-muted-foreground">
            {{ t('notificationChannels.events.libraries.noMatch') }}
          </p>
          <label
            v-for="library in shown"
            :key="library.id"
            class="flex min-h-9 cursor-pointer items-center gap-2.5 px-3.5 py-1.5 hover:bg-accent has-disabled:cursor-default has-disabled:text-muted-foreground has-disabled:hover:bg-transparent"
          >
            <input
              type="checkbox"
              class="size-4 shrink-0 cursor-pointer rounded-xs border-input accent-primary disabled:cursor-default"
              :checked="isChosen(library.id)"
              :disabled="onlyLess && isAdding([library.id])"
              @change="handleLibrary($event, library.id)"
            />
            <span class="min-w-0 [overflow-wrap:anywhere]">{{ library.name }}</span>
          </label>
          <label
            v-if="unseen.length > 0 && !query"
            class="flex min-h-9 cursor-pointer items-center gap-2.5 px-3.5 py-1.5 hover:bg-accent has-disabled:cursor-default has-disabled:hover:bg-transparent"
          >
            <input
              type="checkbox"
              class="size-4 shrink-0 cursor-pointer rounded-xs border-input accent-primary disabled:cursor-default"
              :checked="isUnseenChosen"
              :disabled="isUnseenLocked"
              @change="handleUnseen"
            />
            <span class="min-w-0 text-muted-foreground">{{ t('notificationChannels.events.libraries.unseen', { count: unseen.length }) }}</span>
          </label>
          <p v-if="limited && unseen.length > 0 && !query" class="px-3.5 pt-1 pb-2 text-xs leading-[1.5] text-muted-foreground">
            {{ t('notificationChannels.events.libraries.onlyLess', { count: unseen.length }) }}
          </p>
        </div>
      </div>
    </PopoverContent>
  </Popover>
</template>
