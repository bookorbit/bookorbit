<script setup lang="ts">
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { isSameNarrator, MAX_BOOK_REQUEST_NARRATOR_LENGTH, type MetadataCandidate } from '@bookorbit/types'
import { Input } from '@/components/ui/input'
import type { RequestForm } from '../composables/useRequestForm'
import { narratorsNamedIn } from '../requestNarrator'

/**
 * Who should read the audiobook: typed, or picked from the readers the search results name. Offered
 * and never filled in, because naming somebody rules out every release that names nobody.
 */
const props = defineProps<{ form: RequestForm; candidates: readonly MetadataCandidate[]; inputClass?: string }>()
const { t } = useI18n()
const id = useId()

const suggestions = computed(() => narratorsNamedIn(props.candidates))

function isChosen(name: string): boolean {
  return isSameNarrator(name, props.form.narrator.value)
}

function toggle(name: string) {
  props.form.setNarrator(isChosen(name) ? '' : name)
}

function handleInput(value: string | number) {
  props.form.setNarrator(String(value))
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-1.5">
    <label :for="`${id}-narrator`" class="text-xs font-medium text-foreground">{{ t('bookRequests.search.narratorLabel') }}</label>
    <Input
      :id="`${id}-narrator`"
      :model-value="form.narrator.value"
      type="text"
      autocomplete="off"
      :maxlength="MAX_BOOK_REQUEST_NARRATOR_LENGTH"
      :class="inputClass"
      :placeholder="t('bookRequests.search.narratorAny')"
      :aria-describedby="`${id}-narrator-hint`"
      data-testid="request-narrator"
      @update:model-value="handleInput"
    />
    <div v-if="suggestions.length" role="group" :aria-label="t('bookRequests.search.narratorSuggestions')" class="flex flex-wrap gap-1.5">
      <button
        v-for="name in suggestions"
        :key="name"
        type="button"
        class="inline-flex h-7 max-w-full items-center rounded-full border px-2.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
        :class="
          isChosen(name)
            ? 'border-primary bg-primary/12 text-primary'
            : 'border-input bg-card text-muted-foreground hover:text-foreground focus-visible:text-foreground'
        "
        :aria-pressed="isChosen(name)"
        @click="toggle(name)"
      >
        <span class="truncate">{{ name }}</span>
      </button>
    </div>
    <p :id="`${id}-narrator-hint`" class="text-xs text-muted-foreground">{{ t('bookRequests.search.narratorHint') }}</p>
  </div>
</template>
