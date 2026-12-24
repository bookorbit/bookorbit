<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Loader2, X } from '@lucide/vue'
import { DialogClose, DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { Button } from '@/components/ui/button'

/** The frame the session dialogs share: a sheet on a phone, a small window elsewhere. */
const props = withDefaults(
  defineProps<{
    title: string
    submitLabel: string
    busy: boolean
    error?: string | null
    destructive?: boolean
    submitDisabled?: boolean
    stoppable?: boolean
  }>(),
  { error: null, destructive: false, submitDisabled: false, stoppable: false },
)
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ submit: [] }>()

const { t } = useI18n()

/** A change being saved keeps the dialog open; work that can be stopped does not. */
const held = computed(() => props.busy && !props.stoppable)

function handleOpenChange(next: boolean) {
  if (!held.value) open.value = next
}

function handleSubmit() {
  if (!props.busy && !props.submitDisabled) emit('submit')
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        aria-modal="true"
        :aria-describedby="undefined"
        class="fixed inset-x-0 bottom-0 z-[70] flex max-h-[92svh] flex-col rounded-t-[18px] border border-border bg-card text-foreground shadow-xl focus-visible:outline-none md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:max-h-[calc(100svh-3rem)] md:w-[420px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[14px]"
      >
        <form class="flex min-h-0 flex-col" novalidate @submit.prevent="handleSubmit">
          <header class="flex items-center justify-between ps-[18px] pe-2.5 pt-3 pb-1">
            <DialogTitle class="text-[15px] font-[650]">{{ title }}</DialogTitle>
            <DialogClose
              class="grid size-8 place-items-center rounded-md text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              :aria-label="t('common.close')"
            >
              <X class="size-4" aria-hidden="true" />
            </DialogClose>
          </header>
          <div class="grid min-h-0 gap-3.5 overflow-y-auto px-[18px] pt-2.5 pb-4">
            <slot />
            <p v-if="error" class="text-xs leading-[17px] text-destructive" role="alert">{{ error }}</p>
          </div>
          <footer class="flex justify-end gap-2 border-t border-border px-[18px] py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <DialogClose as-child>
              <Button type="button" variant="outline" size="sm" class="max-md:h-[42px] max-md:flex-1" :disabled="held">{{
                t('common.cancel')
              }}</Button>
            </DialogClose>
            <Button
              type="submit"
              size="sm"
              :variant="destructive ? 'destructive' : 'default'"
              class="max-md:h-[42px] max-md:flex-1"
              :disabled="busy || submitDisabled"
            >
              <Loader2 v-if="busy" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />{{ submitLabel }}
            </Button>
          </footer>
        </form>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
