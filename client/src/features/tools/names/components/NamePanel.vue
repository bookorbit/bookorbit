<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight, X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import type { SimilarName } from '@bookorbit/types'
import type { OpenName } from '../composables/useNameDetail'
import { nameBooksRoute } from '../lib/links'
import type { NameAction } from '../lib/table'
import NamePanelBody from './NamePanelBody.vue'
import NamesIconButton from './NamesIconButton.vue'

/** One name with everything that can be done to it: beside the table, or a sheet on a phone. */
const props = defineProps<{ detail: OpenName | null; failed: boolean; phone: boolean; over: boolean; busy: boolean }>()
const emit = defineEmits<{
  close: []
  retry: []
  act: [action: NameAction]
  useSortName: [sortName: string]
  mergeWith: [other: SimilarName]
  keepApart: [other: SimilarName]
}>()

const { t } = useI18n()

const title = computed(() => props.detail?.name ?? '')
const booksText = computed(() => (props.detail ? t('tools.names.bookCount', { count: props.detail.bookCount }) : ''))
const photo = computed(() => (props.detail?.hasPhoto ? `/api/v1/authors/${props.detail.id}/thumbnail` : ''))
const photoFailed = ref(false)
const link = computed(() => {
  const detail = props.detail
  const to = detail ? nameBooksRoute(detail.kind, detail.id) : null
  if (!detail || !to) return null
  const text =
    detail.kind === 'author' || detail.kind === 'series'
      ? t(`tools.names.openPage.${detail.kind}`)
      : t('tools.names.panel.showBooks', { count: detail.bookCount })
  return detail.bookCount > 0 || detail.kind === 'author' ? { to, text } : null
})

watch(photo, () => {
  photoFailed.value = false
})

function handlePhotoError() {
  photoFailed.value = true
}

function handleClose() {
  emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) emit('close')
}

function handleRetry() {
  emit('retry')
}

function handleAct(action: NameAction) {
  emit('act', action)
}

function handleUseSortName(sortName: string) {
  emit('useSortName', sortName)
}

function handleMergeWith(other: SimilarName) {
  emit('mergeWith', other)
}

function handleKeepApart(other: SimilarName) {
  emit('keepApart', other)
}
</script>

<template>
  <DialogRoot v-if="phone" :open="true" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
      <DialogContent
        aria-modal="true"
        class="fixed inset-x-0 bottom-0 z-50 flex h-[min(744px,calc(100dvh-3rem))] flex-col overflow-hidden rounded-t-xl border-t border-border bg-card shadow-xl focus-visible:outline-none"
      >
        <div class="flex items-start gap-3 px-4 pt-4 pb-3">
          <img
            v-if="photo && !photoFailed"
            :src="photo"
            alt=""
            width="40"
            height="40"
            class="size-10 shrink-0 rounded-full object-cover"
            @error="handlePhotoError"
          />
          <div class="min-w-0 flex-1">
            <DialogTitle class="truncate text-lg leading-7 font-semibold text-foreground">{{ title }}</DialogTitle>
            <DialogDescription class="text-xs text-muted-foreground">{{ booksText }}</DialogDescription>
          </div>
          <NamesIconButton :icon="X" :label="t('common.close')" size="md" :icon-size="17" @click="handleClose" />
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto px-4">
          <NamePanelBody
            v-if="detail"
            :detail="detail"
            phone
            :busy="busy"
            @act="handleAct"
            @use-sort-name="handleUseSortName"
            @merge-with="handleMergeWith"
            @keep-apart="handleKeepApart"
          />
        </div>
        <div v-if="link" class="flex flex-none gap-2 border-t border-border px-4 pt-3 pb-6">
          <RouterLink
            :to="link.to"
            class="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-md border border-border bg-card px-4 text-sm font-semibold whitespace-nowrap text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >{{ link.text }}</RouterLink
          >
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
  <aside
    v-else
    :aria-label="title"
    class="flex w-[360px] shrink-0 flex-col border-s border-border bg-card"
    :class="over ? 'absolute inset-y-0 end-0 z-30 max-w-full shadow-xl' : ''"
    @keydown.esc="handleClose"
  >
    <div class="flex items-start gap-3 px-4 pt-4 pb-3">
      <img
        v-if="photo && !photoFailed"
        :src="photo"
        alt=""
        width="40"
        height="40"
        class="size-10 shrink-0 rounded-full object-cover"
        @error="handlePhotoError"
      />
      <div class="min-w-0 flex-1">
        <h2 class="min-h-6 truncate text-base font-semibold text-foreground" :title="title">{{ title }}</h2>
        <p class="mt-0.5 min-h-4 text-xs text-muted-foreground">{{ booksText }}</p>
      </div>
      <NamesIconButton :icon="X" :label="t('common.close')" :icon-size="16" @click="handleClose" />
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto px-4">
      <NamePanelBody
        v-if="detail"
        :detail="detail"
        :phone="false"
        :busy="busy"
        @act="handleAct"
        @use-sort-name="handleUseSortName"
        @merge-with="handleMergeWith"
        @keep-apart="handleKeepApart"
      />
      <div v-else-if="failed" class="flex flex-col items-start gap-3 text-sm text-foreground">
        <p>{{ t('tools.names.loadFailed') }}</p>
        <button
          type="button"
          class="inline-flex h-8 items-center rounded-md border border-border bg-card px-2.5 text-xs font-semibold hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          @click="handleRetry"
        >
          {{ t('common.retry') }}
        </button>
      </div>
    </div>
    <div v-if="link" class="flex h-11 flex-none items-center border-t border-border px-4">
      <RouterLink
        :to="link.to"
        class="inline-flex items-center gap-1.5 rounded-xs text-xs font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {{ link.text }}
        <ArrowUpRight :size="13" class="shrink-0 rtl:-scale-x-100" aria-hidden="true" />
      </RouterLink>
    </div>
  </aside>
</template>
