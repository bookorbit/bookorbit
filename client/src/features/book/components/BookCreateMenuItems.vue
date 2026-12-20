<script setup lang="ts">
import type { BookCard } from '@bookorbit/types'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { AudioLines, Galaxy, Sparkles } from '@lucide/vue'

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from '@/components/ui/dropdown-menu'
import { useBookCreateActions } from '../composables/useBookCreateActions'

const props = defineProps<{ book: Pick<BookCard, 'id' | 'title' | 'status' | 'libraryId' | 'files'> & Partial<Pick<BookCard, 'language'>> }>()

const { t } = useI18n()
const { offersStoryGuide, offersReadAloud, openStoryGuide, openReadAloud } = useBookCreateActions(() => props.book)

/** One entry stands on its own; a submenu holding a single item is a click for nothing. */
const nested = computed(() => offersStoryGuide.value && offersReadAloud.value)

function handleStoryGuide(event: Event) {
  openStoryGuide(event)
}

function handleReadAloud(event: Event) {
  openReadAloud(event)
}
</script>

<template>
  <DropdownMenuSub v-if="nested">
    <DropdownMenuSubTrigger data-testid="book-menu-create">
      <Sparkles class="size-4 mr-2" />
      {{ t('book.actions.create') }}
    </DropdownMenuSubTrigger>
    <DropdownMenuSubContent>
      <DropdownMenuItem data-testid="book-menu-story-guide" @click="handleStoryGuide">
        <Galaxy class="size-4 mr-2" />
        {{ t('book.actions.storyGuide') }}
      </DropdownMenuItem>
      <DropdownMenuItem data-testid="book-menu-read-aloud" @click="handleReadAloud">
        <AudioLines class="size-4 mr-2" />
        {{ t('book.actions.readAloud') }}
      </DropdownMenuItem>
    </DropdownMenuSubContent>
  </DropdownMenuSub>
  <DropdownMenuItem v-else-if="offersStoryGuide" data-testid="book-menu-story-guide" @click="handleStoryGuide">
    <Galaxy class="size-4 mr-2" />
    {{ t('book.actions.buildStoryGuide') }}
  </DropdownMenuItem>
  <DropdownMenuItem v-else-if="offersReadAloud" data-testid="book-menu-read-aloud" @click="handleReadAloud">
    <AudioLines class="size-4 mr-2" />
    {{ t('book.actions.createReadAloud') }}
  </DropdownMenuItem>
</template>
