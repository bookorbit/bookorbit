<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Search } from '@lucide/vue'
import SessionBookLine from './SessionBookLine.vue'
import { useMergeBookPicker } from '../../composables/useMergeBookPicker'
import { sessionBookFromCard, type SessionBook } from '../../lib/session-book'
import { SESSION_FIELD, SESSION_INPUT, SESSION_NOTE } from './session-form-styles'

/** Books read lately are offered at once; typing searches every library the reader can see. */
const props = defineProps<{ recent: SessionBook[] }>()
const book = defineModel<SessionBook | null>({ required: true })

const { t } = useI18n()
const picker = useMergeBookPicker()
const inputId = useId()
const query = ref('')

const typed = computed(() => query.value.trim() !== '')
const books = computed(() => (typed.value ? picker.results.value.map(sessionBookFromCard) : props.recent))
const note = computed(() => {
  if (!typed.value) return books.value.length > 0 ? t('readingSession.book.recent') : ''
  if (picker.failed.value) return t('book.merge.picker.failed')
  if (picker.searching.value) return t('common.loading')
  return books.value.length === 0 ? t('book.merge.picker.empty') : ''
})

function handleInput(event: Event) {
  query.value = (event.target as HTMLInputElement).value
  picker.search(null, query.value)
}

function handlePick(picked: SessionBook) {
  book.value = picked
}

function handleChange() {
  book.value = null
}
</script>

<template>
  <div v-if="book" class="flex items-center justify-between gap-3">
    <SessionBookLine :book="book" />
    <button
      type="button"
      class="shrink-0 rounded-sm text-[12.5px] font-semibold text-foreground underline-offset-[3px] hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      @click="handleChange"
    >
      {{ t('readingSession.book.change') }}
    </button>
  </div>
  <div v-else :class="SESSION_FIELD">
    <label :for="inputId">{{ t('readingSession.book.label') }}</label>
    <span class="relative">
      <Search class="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        :id="inputId"
        type="search"
        autocomplete="off"
        :value="query"
        :placeholder="t('book.merge.picker.searchPlaceholder')"
        :class="[SESSION_INPUT, 'ps-8']"
        @input="handleInput"
      />
    </span>
    <p :class="[SESSION_NOTE, !note && 'sr-only']" role="status">{{ note }}</p>
    <ul v-if="books.length" class="-mx-1.5 max-h-[248px] overflow-y-auto">
      <li v-for="option in books" :key="option.id">
        <button
          type="button"
          class="w-full rounded-md px-1.5 py-[5px] hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          @click="handlePick(option)"
        >
          <SessionBookLine :book="option" />
        </button>
      </li>
    </ul>
  </div>
</template>
