<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { TriangleAlert, X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import EmphasisText from './EmphasisText.vue'
import NamesIconButton from './NamesIconButton.vue'

/** A dialog in the middle on a computer, a sheet from the bottom on a phone. */
const props = withDefaults(
  defineProps<{
    title: string
    /** May hold values marked with `strong`. */
    lead?: string
    phone: boolean
    width?: number
    danger?: boolean
    busy?: boolean
  }>(),
  { lead: '', width: 480 },
)

const emit = defineEmits<{ close: [] }>()
const slots = defineSlots<{ default?(): unknown; footer(): unknown }>()

const { t } = useI18n()

function handleOpenChange(open: boolean) {
  if (!open) handleClose()
}

function handleClose() {
  if (!props.busy) emit('close')
}
</script>

<template>
  <DialogRoot :open="true" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        v-if="phone"
        aria-modal="true"
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[calc(100dvh-2rem)] flex-col rounded-t-xl border-t border-border bg-card shadow-xl focus-visible:outline-none"
      >
        <div class="flex-none px-4 pt-4">
          <div class="flex items-start justify-between gap-3">
            <DialogTitle class="min-w-0 pt-1 text-lg leading-6 font-semibold wrap-anywhere text-foreground">{{ title }}</DialogTitle>
            <NamesIconButton :icon="X" :label="t('common.close')" size="md" :icon-size="16" @click="handleClose" />
          </div>
          <DialogDescription v-if="lead" class="mt-1 text-sm text-muted-foreground"><EmphasisText :text="lead" /></DialogDescription>
          <DialogDescription v-else class="sr-only">{{ title }}</DialogDescription>
        </div>
        <div v-if="slots.default" class="min-h-0 overflow-y-auto px-4 pt-4"><slot /></div>
        <div class="mt-4 flex flex-none gap-2 border-t border-border px-4 pt-3 pb-6 [&>*]:flex-1"><slot name="footer" /></div>
      </DialogContent>
      <DialogContent
        v-else
        aria-modal="true"
        class="fixed top-1/2 left-1/2 z-[70] max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none"
        :style="{ width: `${width}px` }"
      >
        <div class="flex items-start gap-3">
          <div v-if="danger" class="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10">
            <TriangleAlert :size="20" class="shrink-0 text-destructive" aria-hidden="true" />
          </div>
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-lg font-semibold wrap-anywhere text-foreground">{{ title }}</DialogTitle>
            <DialogDescription v-if="lead" class="mt-1 text-sm text-muted-foreground"><EmphasisText :text="lead" /></DialogDescription>
            <DialogDescription v-else class="sr-only">{{ title }}</DialogDescription>
          </div>
        </div>
        <div v-if="slots.default" class="mt-4"><slot /></div>
        <div class="mt-6 flex justify-end gap-2"><slot name="footer" /></div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
