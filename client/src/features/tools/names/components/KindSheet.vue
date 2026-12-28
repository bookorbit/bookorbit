<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import type { NamesSummary } from '@bookorbit/types'
import { formatNumber } from '@/i18n/formatters'
import { NAME_KINDS, REMEMBERED_SECTIONS, SECTION_ICONS, sectionCount, type NamesSection } from '../lib/kinds'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{ section: NamesSection; summary: NamesSummary | null }>()
const emit = defineEmits<{ pick: [section: NamesSection]; close: [] }>()

const { t } = useI18n()

const remembered = computed(() => REMEMBERED_SECTIONS.filter((section) => props.summary === null || sectionCount(section, props.summary) !== null))
const parts = computed(() => [
  { key: 'names', sections: NAME_KINDS as readonly NamesSection[] },
  { key: 'remembered', sections: remembered.value as readonly NamesSection[] },
])

function countText(section: NamesSection): string {
  const count = sectionCount(section, props.summary)
  return count === null ? '' : formatNumber(count)
}

function handlePick(section: NamesSection) {
  emit('pick', section)
}

function handleClose() {
  emit('close')
}

function handleOpenChange(open: boolean) {
  if (!open) emit('close')
}
</script>

<template>
  <DialogRoot :open="true" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-50 bg-scrim" />
      <DialogContent
        aria-modal="true"
        class="fixed inset-x-0 bottom-0 z-50 flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-t-xl border-t border-border bg-card shadow-xl focus-visible:outline-none"
      >
        <div class="flex items-start gap-3 px-4 pt-4 pb-3">
          <DialogTitle class="min-w-0 flex-1 truncate text-lg leading-7 font-semibold text-foreground">{{ t('tools.names.types') }}</DialogTitle>
          <DialogDescription class="sr-only">{{ t('tools.names.railLabel') }}</DialogDescription>
          <NamesIconButton :icon="X" :label="t('common.close')" size="md" :icon-size="17" @click="handleClose" />
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          <div class="-mx-1">
            <template v-for="part in parts" :key="part.key">
              <p
                v-if="part.key === 'remembered'"
                class="mt-2 border-t border-border px-3 pt-4 pb-1 text-xs font-semibold tracking-wider text-muted-foreground uppercase"
              >
                {{ t('tools.names.remembered') }}
              </p>
              <button
                v-for="item in part.sections"
                :key="item"
                type="button"
                class="flex h-11 w-full items-center gap-3 rounded-md px-3 text-start text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                :class="item === section ? 'bg-primary/10 font-semibold text-primary' : 'font-medium text-foreground'"
                :aria-current="item === section || undefined"
                @click="handlePick(item)"
              >
                <component :is="SECTION_ICONS[item]" :size="17" class="shrink-0" aria-hidden="true" />
                <span class="flex-1">{{ t(`tools.names.sections.${item}`) }}</span>
                <span class="text-xs tabular-nums" :class="item === section ? 'text-primary' : 'text-muted-foreground'">{{ countText(item) }}</span>
              </button>
            </template>
          </div>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
