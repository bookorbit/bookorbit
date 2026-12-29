<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GitMerge, Pencil, Split, Trash2, X } from '@lucide/vue'
import { SPLITTABLE_NAME_KINDS, type SimilarName } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import type { OpenName } from '../composables/useNameDetail'
import { STATE_DOTS } from '../lib/states'
import type { NameAction } from '../lib/table'
import NameBookCover from './NameBookCover.vue'
import NamesButton from './NamesButton.vue'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{ detail: OpenName; phone: boolean; busy: boolean }>()
const emit = defineEmits<{
  act: [action: NameAction]
  useSortName: [sortName: string]
  mergeWith: [other: SimilarName]
  keepApart: [other: SimilarName]
}>()

const { t } = useI18n()

const canSplit = computed(() => SPLITTABLE_NAME_KINDS.includes(props.detail.kind))
const HEADING = 'text-xs font-semibold tracking-wider text-muted-foreground uppercase'

function handleAct(action: NameAction) {
  emit('act', action)
}

function handleUseSortName() {
  if (props.detail.suggestedSortName) emit('useSortName', props.detail.suggestedSortName)
}

function handleMergeWith(other: SimilarName) {
  emit('mergeWith', other)
}

function handleKeepApart(other: SimilarName) {
  emit('keepApart', other)
}
</script>

<template>
  <div class="grid grid-cols-2 gap-2">
    <NamesButton
      :label="t('tools.names.actions.rename')"
      :icon="Pencil"
      :size="phone ? 'touch' : 'md'"
      :class="phone ? 'px-3' : ''"
      @click="handleAct('rename')"
    />
    <NamesButton
      :label="t('tools.names.actions.merge')"
      :icon="GitMerge"
      :size="phone ? 'touch' : 'md'"
      :class="phone ? 'px-3' : ''"
      @click="handleAct('merge')"
    />
    <NamesButton
      v-if="canSplit"
      :label="t('tools.names.actions.split')"
      :icon="Split"
      :size="phone ? 'touch' : 'md'"
      :class="phone ? 'px-3' : ''"
      @click="handleAct('split')"
    />
    <NamesButton
      :label="t('tools.names.actions.delete')"
      :icon="Trash2"
      variant="danger"
      :size="phone ? 'touch' : 'md'"
      :class="phone ? 'px-3' : ''"
      @click="handleAct('delete')"
    />
  </div>

  <div v-if="detail.kind === 'author'" class="mt-4">
    <div class="flex items-center gap-2 border-y border-border" :class="phone ? 'h-[52px]' : 'h-[41px]'">
      <span class="w-[60px] shrink-0 text-xs whitespace-nowrap text-muted-foreground">{{ t('tools.names.columns.sortName') }}</span>
      <span
        class="min-w-0 flex-1 truncate text-sm"
        :class="detail.sortName ? 'text-foreground' : 'text-muted-foreground'"
        :title="detail.sortName ?? undefined"
      >
        {{ detail.sortName ?? t('tools.names.sortName.notSet') }}
      </span>
      <NamesButton
        v-if="detail.suggestedSortName"
        :label="t('tools.names.sortName.use', { sortName: detail.suggestedSortName })"
        :size="phone ? 'md' : 'row'"
        :disabled="busy"
        @click="handleUseSortName"
      />
      <NamesIconButton :icon="Pencil" :label="t('tools.names.actions.sort-name')" :size="phone ? 'lg' : 'sm'" @click="handleAct('sort-name')" />
    </div>
  </div>

  <div v-if="detail.similar.length > 0" class="mt-5">
    <h3 :class="HEADING">{{ t('tools.names.panel.similar') }}</h3>
    <ul class="mt-1">
      <li
        v-for="other in detail.similar"
        :key="other.id"
        class="flex items-center gap-2 border-b border-border last:border-b-0"
        :class="phone ? 'h-[52px]' : 'h-[41px]'"
      >
        <span class="size-[7px] shrink-0 rounded-full" :class="STATE_DOTS[other.state]" aria-hidden="true"></span>
        <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground" :title="other.name">{{ other.name }}</span>
        <span class="sr-only">{{ t(`tools.names.states.${other.state}`) }}</span>
        <span class="text-xs tabular-nums text-muted-foreground">{{ formatNumber(other.bookCount) }}</span>
        <NamesButton
          :label="t('tools.names.actions.mergeNow')"
          :aria-label="t('tools.names.mergeWithName', { name: other.name })"
          size="row"
          :class="phone ? 'h-9 gap-1.5' : ''"
          @click="handleMergeWith(other)"
        />
        <NamesIconButton
          :icon="X"
          :label="t('tools.names.apart.keep', { name: other.name })"
          :size="phone ? 'lg' : 'sm'"
          :disabled="busy"
          @click="handleKeepApart(other)"
        />
      </li>
    </ul>
  </div>

  <div v-if="detail.books.length > 0" class="mt-5">
    <h3 :class="HEADING">{{ t('tools.names.columns.books') }}</h3>
    <ul class="mt-1">
      <li v-for="book in detail.books" :key="book.id" class="border-b border-border last:border-b-0">
        <RouterLink
          :to="{ name: 'book-detail', params: { bookId: book.id } }"
          class="flex h-[51px] items-center gap-3 rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <NameBookCover :book="book" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium text-foreground">{{ book.title }}</span>
            <span v-if="book.detail" class="block truncate text-xs text-muted-foreground">{{ book.detail }}</span>
          </span>
        </RouterLink>
      </li>
    </ul>
  </div>
</template>
