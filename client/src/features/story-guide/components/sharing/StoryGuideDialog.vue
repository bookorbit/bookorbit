<script setup lang="ts">
import { useTemplateRef, type ComponentPublicInstance } from 'vue'
import { X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { useI18n } from 'vue-i18n'

import { Button } from '@/components/ui/button'

/** The frame of the export and import dialogs: a sheet from below on a phone, a centred box elsewhere. */
const props = defineProps<{
  open: boolean
  title: string
  description: string
  width: 'small' | 'medium' | 'wide'
  /** A click beside the dialog leaves it open, because an answer in it would be lost. */
  holds?: boolean
  /** Where focus goes when the dialog closes. */
  returnFocus?: () => HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()

const content = useTemplateRef<ComponentPublicInstance>('content')

const WIDTHS = { small: 'sm:max-w-[480px]', medium: 'sm:max-w-[600px]', wide: 'sm:max-w-[780px]' }

function close() {
  emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) close()
}

function handleInteractOutside(event: Event) {
  if (props.holds) event.preventDefault()
}

/** Focus starts on what the dialog is for, when it has such a control, instead of on Close. */
function handleOpenAutoFocus(event: Event) {
  const target = event.target instanceof HTMLElement ? event.target : null
  const first = target?.querySelector<HTMLElement>('[data-autofocus]')
  if (!first) return
  event.preventDefault()
  first.focus()
}

/** For when what had the focus has made way for something else. */
function keepFocus() {
  const element = content.value?.$el
  if (element instanceof HTMLElement && !element.contains(document.activeElement)) element.focus()
}

defineExpose({ keepFocus })

function handleCloseAutoFocus(event: Event) {
  const target = props.returnFocus?.()
  if (!target?.isConnected) return
  event.preventDefault()
  target.focus()
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        ref="content"
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[92svh] flex-col overflow-hidden rounded-t-[18px] border border-border bg-card text-[13px] leading-[18px] text-foreground shadow-xl focus-visible:outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[calc(100svh-4rem)] sm:w-[calc(100%-2rem)] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"
        :class="WIDTHS[width]"
        aria-modal="true"
        data-testid="story-guide-dialog"
        @interact-outside="handleInteractOutside"
        @open-auto-focus="handleOpenAutoFocus"
        @close-auto-focus="handleCloseAutoFocus"
      >
        <header class="flex flex-none items-start gap-3 px-4 pt-3.5 pb-3 sm:px-[18px]">
          <slot name="picture" />
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-base leading-[22px] font-bold">{{ title }}</DialogTitle>
            <DialogDescription class="mt-0.5 line-clamp-2 text-[12.5px] break-words text-muted-foreground" :title="description">{{
              description
            }}</DialogDescription>
          </div>
          <slot name="tools" />
          <Button type="button" variant="ghost" size="icon-sm" class="-me-1 shrink-0" :aria-label="t('common.close')" @click="close">
            <X class="size-[17px]" aria-hidden="true" />
          </Button>
        </header>
        <slot />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
