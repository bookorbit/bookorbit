<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { FileText, Folder } from '@lucide/vue'
import { formatDate } from '@/i18n/formatters'

const { t } = useI18n()

interface TreeLine {
  name: string
  issue?: Date
}

// Sample file names, not interface copy: they show the shape of a folder, so they stay untranslated.
const lines: TreeLine[] = [
  { name: 'Wired/' },
  { name: '2026-03.pdf', issue: new Date(Date.UTC(2026, 2)) },
  { name: '2026-04.pdf', issue: new Date(Date.UTC(2026, 3)) },
  { name: 'Vogue/' },
  { name: '2026-01.pdf', issue: new Date(Date.UTC(2026, 0)) },
]
</script>

<template>
  <div class="rounded-lg border border-border bg-background px-2.5 py-2" aria-hidden="true">
    <div v-for="line in lines" :key="line.name" class="flex h-5 items-center gap-1.5" :class="line.issue ? 'ps-4' : ''">
      <span v-if="line.issue" class="-ms-2.5 -mt-2.5 h-2.5 w-2 shrink-0 rounded-es-sm border-b border-s border-border" />
      <component :is="line.issue ? FileText : Folder" :size="12" class="shrink-0 text-foreground" />
      <span class="min-w-0 truncate font-mono text-[11.5px] text-foreground" dir="ltr">{{ line.name }}</span>
      <span v-if="line.issue" class="ms-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">{{
        formatDate(line.issue, { month: 'short', timeZone: 'UTC' })
      }}</span>
      <span v-else class="ms-auto shrink-0 rounded-full bg-primary/14 px-1.5 py-px text-[10.5px] font-medium text-primary">
        {{ t('library.creator.scanner.magazines.previewMagazine') }}
      </span>
    </div>
  </div>
</template>
