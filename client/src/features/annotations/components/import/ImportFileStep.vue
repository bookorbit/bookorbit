<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FileUp } from '@lucide/vue'
import { ANNOTATION_IMPORT_COLUMNS } from '@bookorbit/types'

defineProps<{ error: string | null }>()
const emit = defineEmits<{ choose: [file: File] }>()
const { t } = useI18n()

const REQUIRED = ['book', 'text']
// `cfi` is written by the export and means nothing to a person filling in a sheet.
const OPTIONAL = ANNOTATION_IMPORT_COLUMNS.filter((column) => !REQUIRED.includes(column) && column !== 'cfi')
const TEMPLATE_COLUMNS = ANNOTATION_IMPORT_COLUMNS.filter((column) => column !== 'cfi')

const input = ref<HTMLInputElement | null>(null)
const dragging = ref(false)

function handleOpen() {
  input.value?.click()
}

function handleInput(event: Event) {
  const target = event.currentTarget as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (file) emit('choose', file)
}

function handleDragOver() {
  dragging.value = true
}

function handleDragLeave() {
  dragging.value = false
}

function handleDrop(event: DragEvent) {
  dragging.value = false
  const file = event.dataTransfer?.files[0]
  if (file) emit('choose', file)
}

function handleTemplate() {
  // The mark makes Excel read and save the file as UTF-8.
  const url = URL.createObjectURL(new Blob([`﻿${TEMPLATE_COLUMNS.join(',')}\r\n`], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'highlights-template.csv'
  link.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <div class="flex flex-col gap-4 px-4 pt-1 pb-5 sm:px-[18px]">
    <input
      ref="input"
      type="file"
      accept=".csv,.json,text/csv,application/json"
      class="hidden"
      tabindex="-1"
      aria-hidden="true"
      @change="handleInput"
    />
    <button
      type="button"
      data-testid="import-dropzone"
      class="flex w-full flex-col items-center gap-1 rounded-[10px] border-2 border-dashed px-5 py-7 text-center transition-colors focus-visible:outline-2 focus-visible:outline-ring"
      :class="dragging ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40'"
      @click="handleOpen"
      @dragover.prevent="handleDragOver"
      @dragleave="handleDragLeave"
      @drop.prevent="handleDrop"
    >
      <span class="mb-2 grid size-11 place-items-center rounded-[10px] bg-primary/15 text-primary"><FileUp :size="21" aria-hidden="true" /></span>
      <span class="hidden text-sm font-semibold text-foreground sm:block">{{ t('annotations.import.drop') }}</span>
      <span class="text-sm font-semibold text-foreground sm:hidden">{{ t('annotations.import.chooseFile') }}</span>
      <span class="text-[12.5px] text-muted-foreground">{{ t('annotations.import.fileTypes') }}</span>
    </button>

    <p v-if="error" role="alert" class="rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-[13px] text-foreground">
      {{ error }}
    </p>

    <section class="flex flex-col gap-2.5">
      <h3 class="text-[13px] font-bold text-foreground">{{ t('annotations.import.columns') }}</h3>
      <dl class="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-2 text-[12.5px]">
        <dt class="text-muted-foreground">{{ t('annotations.import.required') }}</dt>
        <dd class="flex flex-wrap gap-1.5">
          <code v-for="column in REQUIRED" :key="column" class="rounded-md bg-primary/15 px-2 py-0.5 font-mono text-xs font-bold text-primary">{{
            column
          }}</code>
        </dd>
        <dt class="text-muted-foreground">{{ t('annotations.import.optional') }}</dt>
        <dd class="flex flex-wrap gap-1.5">
          <code v-for="column in OPTIONAL" :key="column" class="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-foreground">{{ column }}</code>
        </dd>
      </dl>
      <button
        type="button"
        class="self-start rounded-sm text-[13px] font-semibold text-primary underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-ring"
        @click="handleTemplate"
      >
        {{ t('annotations.import.template') }}
      </button>
    </section>
  </div>
</template>
