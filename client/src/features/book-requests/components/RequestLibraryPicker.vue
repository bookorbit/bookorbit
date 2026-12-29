<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookHeadphones, Check, ChevronDown, Library as LibraryIcon, Pin } from '@lucide/vue'
import { BOOK_REQUEST_MEDIA_KINDS, libraryTakesMedium, type BookRequestMediaKind, type Library } from '@bookorbit/types'
import AppIcon from '@/components/AppIcon.vue'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { RequestForm } from '../composables/useRequestForm'
import { requestMediaIcon } from '../requestMedia'

/**
 * The first decision of a request: which library it is for. The format follows from it, so each
 * library in the menu says what it would ask for before it is picked.
 */
const props = defineProps<{ form: RequestForm }>()
/** Open from elsewhere too: the button that cannot send yet opens it instead. */
const open = defineModel<boolean>('open', { default: false })
const { t } = useI18n()

const ONLY_KEYS = { ebook: 'bookRequests.setup.onlyEbook', audiobook: 'bookRequests.setup.onlyAudiobook' } as const
const MENU_ONLY_KEYS = { ebook: 'bookRequests.setup.menuOnlyEbook', audiobook: 'bookRequests.setup.menuOnlyAudiobook' } as const

const destination = computed(() => props.form.destination.value)
const asks = computed(() => destination.value === null)
const urgent = computed(() => asks.value && props.form.settlesOnCreate.value)

const caption = computed(() => {
  if (asks.value) return urgent.value ? t('bookRequests.setup.needed') : t('bookRequests.search.libraryAny')
  if (props.form.onlyMedium.value) return t(ONLY_KEYS[props.form.onlyMedium.value])
  if (props.form.savedSetup.value) return props.form.matchesSetup.value ? t('bookRequests.setup.yours') : t('bookRequests.setup.changed')
  return destination.value?.isDefault ? t('bookRequests.setup.default') : t('bookRequests.setup.none')
})
const showsPin = computed(() => props.form.matchesSetup.value && !props.form.onlyMedium.value)

interface LibraryOption {
  id: number | null
  name: string
  icon: string | null
  selected: boolean
  asksFor: { icon: typeof BookHeadphones; label: string } | null
}

const options = computed<LibraryOption[]>(() => {
  const selectedId = destination.value?.library?.id ?? null
  const listed = props.form.libraries.value.map((library) => ({
    id: library.id,
    name: library.name,
    icon: library.icon ?? null,
    selected: library.id === selectedId,
    asksFor: asksFor(library),
  }))
  // The default can be a library this person cannot open. It is still where the request goes, so it stays on offer.
  const fallback = props.form.instanceDefaultFor(props.form.pairMode.value ? 'ebook' : props.form.mediaKind.value)
  if (fallback.libraryId === null || listed.some((option) => option.id === fallback.libraryId)) return listed
  return [{ id: null, name: fallback.libraryName ?? '', icon: null, selected: selectedId === null && !asks.value, asksFor: null }, ...listed]
})

function asksFor(library: Library): LibraryOption['asksFor'] {
  const kinds = BOOK_REQUEST_MEDIA_KINDS.filter((kind) => libraryTakesMedium(library.allowedFormats ?? [], kind))
  if (kinds.length === 1) return { icon: requestMediaIcon(kinds[0]!), label: t(MENU_ONLY_KEYS[kinds[0]!]) }
  const media = props.form.setupFor(library.id)?.media
  if (!media) return null
  if (media === 'both') return { icon: BookHeadphones, label: t('bookRequests.search.pair.choice') }
  return { icon: requestMediaIcon(media), label: t(`bookRequests.mediaKind.${media satisfies BookRequestMediaKind}`) }
}

function choose(option: LibraryOption) {
  props.form.chooseLibrary(option.id)
}
</script>

<template>
  <DropdownMenu v-model:open="open">
    <DropdownMenuTrigger
      class="group flex h-[58px] w-full items-center gap-3 border-b border-border ps-3 pe-3.5 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      :aria-label="t('bookRequests.setup.libraryLabel', { library: destination?.name ?? t('bookRequests.search.libraryChoose'), caption })"
    >
      <span
        class="flex size-[34px] shrink-0 items-center justify-center rounded-[9px]"
        :class="urgent ? 'bg-warning/14 text-warning' : 'bg-muted text-foreground'"
      >
        <AppIcon :icon="destination?.library?.icon" :fallback="LibraryIcon" :size="17" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="truncate text-sm leading-5 font-semibold">{{ destination?.name ?? t('bookRequests.search.libraryChoose') }}</span>
        <span class="flex min-w-0 items-center gap-[5px] text-xs text-muted-foreground" data-testid="request-library-caption">
          <Pin v-if="showsPin" :size="12" class="shrink-0 fill-current text-primary" aria-hidden="true" />
          <span class="truncate">{{ caption }}</span>
        </span>
      </span>
      <ChevronDown
        class="size-[18px] shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
        aria-hidden="true"
      />
    </DropdownMenuTrigger>
    <DropdownMenuContent
      align="center"
      :side-offset="-4"
      class="max-h-[min(20rem,var(--reka-dropdown-menu-content-available-height))] w-[calc(var(--reka-dropdown-menu-trigger-width)-1rem)] rounded-xl bg-card p-[5px] shadow-[0_16px_40px_rgb(0_0_0/0.55)]"
    >
      <DropdownMenuItem
        v-for="option in options"
        :key="option.id ?? 'default'"
        role="menuitemradio"
        :aria-checked="option.selected"
        class="h-11 gap-3 rounded-lg px-2.5 text-sm font-medium"
        :class="option.selected ? 'bg-muted' : ''"
        @select="choose(option)"
      >
        <span class="flex w-6 shrink-0 justify-center" :class="option.selected ? 'text-primary' : 'text-muted-foreground'">
          <AppIcon :icon="option.icon" :fallback="LibraryIcon" :size="17" />
        </span>
        <span class="min-w-0 flex-1 truncate">{{ option.name }}</span>
        <span v-if="option.asksFor" class="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <component :is="option.asksFor.icon" class="size-3.5" aria-hidden="true" />{{ option.asksFor.label }}
        </span>
        <span class="w-4 shrink-0 text-primary"><Check v-if="option.selected" class="size-4" aria-hidden="true" /></span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>
