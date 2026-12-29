<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Mic, NotebookPen, Pin, PinOff, SlidersHorizontal } from '@lucide/vue'
import { BOOK_REQUEST_FORMATS_BY_MEDIA_KIND, libraryTakesMedium, type BookRequestMediaKind, type MetadataCandidate } from '@bookorbit/types'
import { Select } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { formatLanguageName, formatList } from '@/i18n/formatters'
import type { RequestForm } from '../composables/useRequestForm'
import RequestNarratorField from './RequestNarratorField.vue'

/**
 * Everything about a request that rarely changes, folded to one line that still says what it is set
 * to, so nothing that decides the outcome is hidden along with the fields.
 */
const props = defineProps<{ form: RequestForm; candidates: readonly MetadataCandidate[] }>()
const { t } = useI18n()
const open = ref(false)
const id = useId()

const pair = computed(() => props.form.pairMode.value)
const language = computed(() => (props.form.language.value ? formatLanguageName(props.form.language.value) : t('bookRequests.search.languageAny')))
const audiobookLibrary = computed(() => {
  const chosen = props.form.audioTargetLibraryId.value
  if (chosen !== null) return props.form.libraries.value.find((library) => library.id === chosen)?.name ?? ''
  return props.form.instanceDefaultFor('audiobook').libraryName ?? ''
})

const summary = computed(() => {
  if (pair.value) return props.form.pairLanding.value?.kind ?? 'together'
  return formats.value ? 'formats' : 'any'
})
const formats = computed(() => formatList(props.form.preferredFormats.value[props.form.mediaKind.value].map((format) => format.toUpperCase())))
const hasNote = computed(() => props.form.note.value.trim() !== '')

/** The audiobook of a pair stays with its e-book unless it is sent to one of these. */
const audiobookLibraries = computed(() =>
  props.form.libraries.value.filter(
    (library) => library.id !== props.form.destination.value?.library?.id && libraryTakesMedium(library.allowedFormats ?? [], 'audiobook'),
  ),
)
const audiobookChoice = computed(() => {
  const chosen = props.form.audioTargetLibraryId.value
  return chosen !== null && audiobookLibraries.value.some((library) => library.id === chosen) ? chosen : ''
})
const sameLibraryLabel = computed(() => {
  const fallback = props.form.instanceDefaultFor('audiobook')
  const followsDefault = props.form.targetLibraryId.value === null && fallback.libraryName !== null
  return followsDefault ? t('bookRequests.search.libraryDefault', { library: fallback.libraryName }) : t('bookRequests.quick.details.sameLibrary')
})
const showsFolder = computed(() => props.form.settlesOnCreate.value && props.form.folders.value.length > 1)

const library = computed(() => props.form.destination.value?.library?.name ?? '')
const forgets = computed(() => props.form.matchesSetup.value)

function formatLegend(kind: BookRequestMediaKind): string {
  if (!pair.value) return t('bookRequests.search.preferredFormatsLabel')
  return t(kind === 'audiobook' ? 'bookRequests.search.pair.preferredAudiobookFormats' : 'bookRequests.search.pair.preferredEbookFormats')
}

function toggle() {
  open.value = !open.value
}
function setLanguage(value: string | number) {
  props.form.setLanguage(value === '' ? null : String(value))
}
function pinLanguage() {
  void props.form.toggleLanguageDefault()
}
function setAudiobookLibrary(value: string | number) {
  props.form.chooseAudioLibrary(value === '' ? undefined : Number(value))
}
function setFolder(value: string | number) {
  props.form.pickFolder(Number(value))
}
function setNote(value: string | number) {
  props.form.setNote(String(value))
}
function toggleFormat(format: string, kind: BookRequestMediaKind) {
  props.form.togglePreferredFormat(format, kind)
}
function saveOrForget() {
  void (forgets.value ? props.form.forget() : props.form.remember())
}
</script>

<template>
  <div class="border-t border-border">
    <button
      type="button"
      class="flex min-h-11 w-full items-center gap-[9px] px-3.5 py-2 text-start text-[13px] leading-[18px] text-muted-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      :aria-expanded="open"
      :aria-controls="`${id}-details`"
      @click="toggle"
    >
      <SlidersHorizontal class="size-[15px] shrink-0" aria-hidden="true" />
      <i18n-t
        :keypath="`bookRequests.quick.details.${summary}`"
        tag="span"
        scope="global"
        class="min-w-0 flex-1"
        data-testid="request-details-summary"
      >
        <template #language>
          <span class="font-medium text-foreground">{{ language }}</span>
        </template>
        <template #formats>
          <span class="font-medium text-foreground">{{ formats }}</span>
        </template>
        <template #library>
          <span class="font-medium text-foreground">{{ audiobookLibrary }}</span>
        </template>
      </i18n-t>
      <span
        v-if="form.askedNarrator.value && !open"
        class="inline-flex max-w-[45%] min-w-0 shrink-0 items-center gap-1 text-primary"
        :title="t('bookRequests.releases.narratedBy', { names: form.askedNarrator.value })"
        data-testid="request-details-narrator"
      >
        <Mic class="size-[15px] shrink-0" aria-hidden="true" />
        <span class="sr-only">{{ t('bookRequests.releases.narratedBy', { names: form.askedNarrator.value }) }}</span>
        <span class="truncate" aria-hidden="true">{{ form.askedNarrator.value }}</span>
      </span>
      <span v-if="hasNote && !open" class="shrink-0 text-primary" :title="t('bookRequests.quick.details.noteAdded')">
        <NotebookPen class="size-[15px]" aria-hidden="true" /><span class="sr-only">{{ t('bookRequests.quick.details.noteAdded') }}</span>
      </span>
      <ChevronDown class="size-[18px] shrink-0 transition-transform motion-reduce:transition-none" :class="open && 'rotate-180'" aria-hidden="true" />
    </button>

    <div v-if="open" :id="`${id}-details`" class="flex flex-col gap-3.5 px-3.5 pt-1 pb-3.5">
      <div class="grid gap-x-3 gap-y-3.5" :class="pair ? 'sm:grid-cols-2' : ''">
        <div class="flex min-w-0 flex-col gap-1.5">
          <label :for="`${id}-language`" class="text-xs font-medium">{{ t('bookRequests.search.languageLabel') }}</label>
          <div class="flex gap-1.5">
            <Select :id="`${id}-language`" :model-value="form.language.value ?? ''" class="flex-1" @update:model-value="setLanguage">
              <option value="">{{ t('bookRequests.search.languageAny') }}</option>
              <option v-for="option in form.languageOptions.value" :key="option.code" :value="option.code">{{ option.name }}</option>
            </Select>
            <button
              v-if="form.language.value !== null"
              type="button"
              class="inline-flex size-9 shrink-0 items-center justify-center rounded-md border border-input transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60 motion-reduce:transition-none dark:bg-input/30"
              :class="form.isLanguagePinned.value ? 'text-primary' : 'text-muted-foreground hover:text-foreground focus-visible:text-foreground'"
              :aria-pressed="form.isLanguagePinned.value"
              :aria-label="t('bookRequests.search.languageDefaultToggleLabel')"
              :title="t(form.isLanguagePinned.value ? 'bookRequests.search.languageDefaultClearHint' : 'bookRequests.search.languageDefaultSetHint')"
              :disabled="form.savingLanguage.value"
              @click="pinLanguage"
            >
              <Pin class="size-[15px]" :class="form.isLanguagePinned.value && 'fill-current'" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div v-if="pair" class="flex min-w-0 flex-col gap-1.5">
          <label :for="`${id}-audiobook-library`" class="text-xs font-medium">{{ t('bookRequests.search.pair.audiobookLibraryLabel') }}</label>
          <Select :id="`${id}-audiobook-library`" :model-value="audiobookChoice" @update:model-value="setAudiobookLibrary">
            <option value="">{{ sameLibraryLabel }}</option>
            <option v-for="option in audiobookLibraries" :key="option.id" :value="option.id">{{ option.name }}</option>
          </Select>
        </div>
        <div v-if="showsFolder" class="flex min-w-0 flex-col gap-1.5" :class="pair ? 'sm:col-span-2' : ''">
          <label :for="`${id}-folder`" class="text-xs font-medium">{{ t('bookRequests.search.folderLabel') }}</label>
          <Select :id="`${id}-folder`" :model-value="form.targetFolderId.value ?? ''" @update:model-value="setFolder">
            <option v-for="folder in form.folders.value" :key="folder.id" :value="folder.id">{{ folder.path }}</option>
          </Select>
        </div>
      </div>

      <fieldset v-for="kind in form.formatKinds.value" :key="kind" class="flex min-w-0 flex-col gap-1.5">
        <legend class="mb-1.5 text-xs font-medium">{{ formatLegend(kind) }}</legend>
        <div class="flex flex-wrap gap-1.5">
          <button
            v-for="format in BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[kind]"
            :key="format"
            type="button"
            class="inline-flex h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
            :class="
              form.isPreferredFormat(format, kind)
                ? 'border-primary bg-primary/12 text-primary'
                : 'border-input bg-card text-muted-foreground hover:text-foreground focus-visible:text-foreground'
            "
            :aria-pressed="form.isPreferredFormat(format, kind)"
            :aria-label="t('bookRequests.search.formatToggleAria', { format: format.toUpperCase() })"
            @click="toggleFormat(format, kind)"
          >
            {{ format.toUpperCase() }}
          </button>
        </div>
      </fieldset>

      <RequestNarratorField v-if="form.takesNarrator.value" :form="form" :candidates="candidates" />

      <div class="flex flex-col gap-1.5">
        <label :for="`${id}-note`" class="text-xs font-medium">{{ t('bookRequests.search.noteLabel') }}</label>
        <Textarea
          :id="`${id}-note`"
          :model-value="form.note.value"
          rows="2"
          maxlength="2000"
          class="min-h-0 resize-y"
          :placeholder="t('bookRequests.search.notePlaceholder')"
          @update:model-value="setNote"
        />
      </div>

      <button
        v-if="library"
        type="button"
        class="-mt-0.5 -mb-1 inline-flex h-7 max-w-full min-w-0 items-center gap-[7px] self-start rounded-sm text-[13px] font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        :class="forgets ? 'text-foreground' : 'text-primary'"
        :disabled="form.savingSetup.value"
        @click="saveOrForget"
      >
        <component :is="forgets ? PinOff : Pin" class="size-3.5 shrink-0" aria-hidden="true" />
        <span class="truncate">{{ t(forgets ? 'bookRequests.setup.forget' : 'bookRequests.setup.remember', { library }) }}</span>
      </button>
    </div>
  </div>
</template>
