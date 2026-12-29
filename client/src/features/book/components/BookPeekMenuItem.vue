<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { Eye } from '@lucide/vue'
import type { BookFileRef } from '@bookorbit/types'
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { fileFormatKey, formatKeyName } from '@/features/book/lib/book-formats'
import { isPeekAudio, peekLocation } from '@/features/book/lib/peek-files'

type PeekFile = Pick<BookFileRef, 'id' | 'format' | 'role' | 'mediaOverlay'>

/**
 * Peek in a book's menu, beside Read: a submenu of formats when there is a choice, a plain item for
 * one, nothing when no file can be peeked.
 */
const props = defineProps<{
  bookId: number
  /** Only files Peek can open, in the order to list them. */
  files: readonly PeekFile[]
}>()

const { t } = useI18n()
const router = useRouter()

function formatName(file: PeekFile): string {
  if (isPeekAudio(file)) return t('book.file.audiobook')
  const key = fileFormatKey(file)
  return key ? formatKeyName(key) : t('book.unknownFormat')
}

function peek(file: PeekFile) {
  void router.push(peekLocation(props.bookId, file))
}

function peekOnlyFile() {
  const file = props.files[0]
  if (file) peek(file)
}
</script>

<template>
  <DropdownMenuSub v-if="files.length > 1">
    <DropdownMenuSubTrigger data-testid="book-menu-peek">
      <Eye class="size-4 mr-2" />
      {{ t('book.actions.peek') }}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent>
      <DropdownMenuItem v-for="file in files" :key="file.id" @click="peek(file)">
        <span>{{ formatName(file) }}</span>
        <span v-if="file.role === 'primary'" class="ml-auto pl-4 text-[10px] text-primary">{{ t('book.file.primary') }}</span>
      </DropdownMenuItem>
    </DropdownMenuSubContent>
  </DropdownMenuSub>
  <DropdownMenuItem v-else-if="files.length === 1" data-testid="book-menu-peek" @click="peekOnlyFile">
    <Eye class="size-4 mr-2" />
    {{ t('book.actions.peek') }}
  </DropdownMenuItem>
</template>
