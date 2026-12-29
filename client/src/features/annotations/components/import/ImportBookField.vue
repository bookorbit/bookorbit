<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle, DialogTrigger } from 'reka-ui'
import type { AnnotationImportCandidate } from '@bookorbit/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { AnnotationImportReview } from '../../composables/useAnnotationImportReview'
import type { ImportReviewRow } from '../../lib/import-review'
import ImportBookPicker from './ImportBookPicker.vue'

/** The slot is the button that opens the picker: a popover beside it, or a sheet on a phone. */
const props = defineProps<{ row: ImportReviewRow; review: AnnotationImportReview; sheet: boolean }>()
const { t } = useI18n()

const open = ref(false)

function handleChoose(book: AnnotationImportCandidate) {
  open.value = false
  void props.review.choose(props.row.key, book)
}

function handleSkip() {
  open.value = false
  props.review.skip(props.row.key)
}

/** The picker focuses its own search box. */
function handleOpenFocus(event: Event) {
  event.preventDefault()
}
</script>

<template>
  <DialogRoot v-if="sheet" v-model:open="open">
    <DialogTrigger as-child><slot /></DialogTrigger>
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[80] bg-scrim" />
      <DialogContent
        :aria-describedby="undefined"
        class="fixed inset-x-2 bottom-2 z-[80] flex max-h-[80svh] flex-col rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-xl focus-visible:outline-none"
        @open-auto-focus="handleOpenFocus"
      >
        <DialogTitle class="sr-only">{{ t('annotations.import.pickFor', { title: row.file.title }) }}</DialogTitle>
        <ImportBookPicker :row="row" :review="review" @choose="handleChoose" @skip="handleSkip" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
  <Popover v-else v-model:open="open" modal>
    <PopoverTrigger as-child><slot /></PopoverTrigger>
    <PopoverContent
      align="start"
      :collision-padding="12"
      :aria-label="t('annotations.import.pickFor', { title: row.file.title })"
      class="z-[80] flex max-h-(--reka-popover-content-available-height) w-[372px] flex-col rounded-[10px] p-2"
      @open-auto-focus="handleOpenFocus"
    >
      <ImportBookPicker :row="row" :review="review" @choose="handleChoose" @skip="handleSkip" />
    </PopoverContent>
  </Popover>
</template>
