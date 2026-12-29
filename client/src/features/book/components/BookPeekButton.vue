<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { ChevronDown, Eye } from '@lucide/vue'
import type { BookDetailFile } from '@bookorbit/types'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import BookFormatChip from '@/features/book/components/BookFormatChip.vue'
import { fileFormatKey, formatKeyName } from '@/features/book/lib/book-formats'
import { defaultPeekFile, isPeekAudio, peekLocation } from '@/features/book/lib/peek-files'
import { formatBytes as formatFileSize } from '@/lib/formatting'

type PeekFile = Pick<BookDetailFile, 'id' | 'format' | 'role' | 'sizeBytes' | 'mediaOverlay'>

const props = defineProps<{
  bookId: number
  /** Only files Peek can open, in the order to list them. */
  files: readonly PeekFile[]
}>()

const emit = defineEmits<{
  /** The reader is opening, so a sheet or drawer holding this button can close. */
  opened: []
}>()

const { t } = useI18n()
const router = useRouter()
const listOpen = ref(false)

const defaultFile = computed(() => defaultPeekFile(props.files))
const hasChoice = computed(() => props.files.length > 1)
const defaultLabel = computed(() =>
  defaultFile.value ? t('book.actions.peekFormat', { format: formatName(defaultFile.value) }) : t('book.actions.peek'),
)

function formatName(file: PeekFile): string {
  if (isPeekAudio(file)) return t('book.file.audiobook')
  const key = fileFormatKey(file)
  return key ? formatKeyName(key) : t('book.unknownFormat')
}

/** Beside the chip: the size, or for the audiobook its name, as its first track's size would mislead. */
function rowDetail(file: PeekFile): string {
  return isPeekAudio(file) ? t('book.file.audiobook') : formatFileSize(file.sizeBytes)
}

function peek(file: PeekFile) {
  listOpen.value = false
  void router.push(peekLocation(props.bookId, file))
  emit('opened')
}

function peekDefault() {
  if (defaultFile.value) peek(defaultFile.value)
}

function handleListOpenChange(open: boolean) {
  listOpen.value = open
}
</script>

<template>
  <div v-if="hasChoice" class="flex h-9 shrink-0 overflow-hidden rounded-md border border-input bg-background" data-testid="peek-split">
    <Tooltip>
      <TooltipTrigger as-child>
        <button
          type="button"
          class="flex w-10 items-center justify-center text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          :aria-label="defaultLabel"
          @click="peekDefault"
        >
          <Eye class="size-4" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent>{{ defaultLabel }}</TooltipContent>
    </Tooltip>
    <div class="w-px shrink-0 bg-border" />
    <Popover :open="listOpen" @update:open="handleListOpenChange">
      <PopoverTrigger as-child>
        <button
          type="button"
          class="flex w-7 items-center justify-center text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=open]:bg-muted"
          :aria-label="t('book.actions.choosePeekFormat')"
          :title="t('book.actions.choosePeekFormat')"
          data-testid="peek-choose-format"
        >
          <ChevronDown class="size-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent class="w-56 p-1" align="end">
        <p class="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{{ t('book.actions.peekHint') }}</p>
        <button
          v-for="file in files"
          :key="file.id"
          type="button"
          class="flex w-full items-center gap-2.5 rounded-xs px-2 py-1.5 text-sm transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
          :aria-label="t('book.actions.peekFormat', { format: formatName(file) })"
          data-testid="peek-format-option"
          @click="peek(file)"
        >
          <BookFormatChip :format-key="fileFormatKey(file) ?? '?'" class="shrink-0 rounded-xs px-1.5 py-0.5 text-[10px] tracking-wider" />
          <span class="flex-1 truncate text-start text-xs text-muted-foreground">{{ rowDetail(file) }}</span>
          <span v-if="file.role === 'primary'" class="shrink-0 text-[10px] font-medium text-primary">{{ t('book.file.primary') }}</span>
        </button>
      </PopoverContent>
    </Popover>
  </div>

  <Tooltip v-else-if="defaultFile">
    <TooltipTrigger as-child>
      <button
        type="button"
        class="flex h-9 w-12 shrink-0 items-center justify-center rounded-md border border-input bg-background transition-colors hover:bg-muted"
        :aria-label="defaultLabel"
        @click="peekDefault"
      >
        <Eye class="size-4" aria-hidden="true" />
      </button>
    </TooltipTrigger>
    <TooltipContent>{{ defaultLabel }}</TooltipContent>
  </Tooltip>
</template>
