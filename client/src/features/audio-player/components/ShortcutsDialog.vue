<script setup lang="ts">
import { computed } from 'vue'
import { X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { DialogClose, DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [open: boolean] }>()
const { t } = useI18n()

const rows = computed(() => [
  { keys: [t('audioPlayer.shortcuts.keySpace'), 'K'], action: t('audioPlayer.shortcuts.playPause') },
  { keys: ['J', '←'], action: t('audioPlayer.shortcuts.back') },
  { keys: ['L', '→'], action: t('audioPlayer.shortcuts.forward') },
  { keys: ['['], action: t('audioPlayer.shortcuts.previousChapter') },
  { keys: [']'], action: t('audioPlayer.shortcuts.nextChapter') },
  { keys: ['↑', '↓'], action: t('audioPlayer.shortcuts.volume') },
  { keys: ['M'], action: t('audioPlayer.shortcuts.mute') },
  { keys: ['B'], action: t('audioPlayer.shortcuts.bookmark') },
  { keys: ['<', '>'], action: t('audioPlayer.shortcuts.speed') },
  { keys: ['0', '9'], action: t('audioPlayer.shortcuts.jump') },
  { keys: [t('audioPlayer.shortcuts.keyEsc')], action: t('audioPlayer.shortcuts.minimize') },
  { keys: ['?'], action: t('audioPlayer.shortcuts.help') },
])

function handleOpenChange(value: boolean) {
  emit('update:open', value)
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed left-1/2 top-1/2 z-[70] max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-card p-6 shadow-xl focus-visible:outline-none"
      >
        <div class="flex items-start justify-between gap-4">
          <div>
            <DialogTitle class="text-lg font-semibold text-foreground">{{ t('audioPlayer.shortcuts.title') }}</DialogTitle>
            <DialogDescription class="mt-1 text-sm text-muted-foreground">{{ t('audioPlayer.shortcuts.description') }}</DialogDescription>
          </div>
          <DialogClose
            :aria-label="t('common.close')"
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-foreground hover:bg-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X class="size-4" aria-hidden="true" />
          </DialogClose>
        </div>
        <dl class="mt-4 flex flex-col">
          <div v-for="row in rows" :key="row.action" class="flex items-center justify-between gap-4 border-b border-border/60 py-2 last:border-b-0">
            <dt class="text-sm text-foreground">{{ row.action }}</dt>
            <dd class="flex shrink-0 items-center gap-1">
              <kbd
                v-for="key in row.keys"
                :key="key"
                class="inline-flex h-6 min-w-6 items-center justify-center rounded border border-border bg-muted px-1.5 font-mono text-xs text-foreground"
                >{{ key }}</kbd
              >
            </dd>
          </div>
        </dl>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
