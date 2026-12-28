<script setup lang="ts">
import { computed, nextTick, onMounted, ref, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { TriangleAlert, X } from '@lucide/vue'
import type { EntityType, NameRow } from '@bookorbit/types'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useRenamePreview } from '../composables/useRenamePreview'
import { strong } from '../lib/emphasis'
import EmphasisText from './EmphasisText.vue'
import NamesButton from './NamesButton.vue'
import NamesIconButton from './NamesIconButton.vue'

const props = defineProps<{ kind: EntityType; row: NameRow; busy: boolean }>()
const emit = defineEmits<{ save: [name: string, updateFiles: boolean]; cancel: [] }>()

const { t } = useI18n()

const typed = ref(props.row.name)
const field = ref<HTMLInputElement | null>(null)
const note = ref<HTMLElement | null>(null)
const { wanted, changed, joins, files, books, updateFiles, submit } = useRenamePreview(toRef(props, 'kind'), toRef(props, 'row'), typed)

const warning = computed(() =>
  joins.value ? t('tools.names.rename.joins', { name: strong(joins.value.name), count: joins.value.bookCount, books: books.value }) : '',
)
const filesText = computed(() => t('tools.names.alsoFiles', { count: files.value }))

watch([warning, files], async () => {
  await nextTick()
  note.value?.scrollIntoView({ block: 'nearest' })
})

onMounted(() => {
  field.value?.focus()
  field.value?.select()
})

function handleSave() {
  submit(() => emit('save', wanted.value, files.value > 0 && updateFiles.value))
}

function handleCancel() {
  emit('cancel')
}
</script>

<template>
  <div class="relative z-10" @keydown.esc.stop="handleCancel">
    <form class="flex items-center gap-1.5" @submit.prevent="handleSave">
      <input
        ref="field"
        v-model="typed"
        type="text"
        maxlength="500"
        autocomplete="off"
        :aria-label="t('tools.names.rename.fieldFor', { name: row.name })"
        class="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-sm font-medium text-foreground outline-none focus:border-ring focus:ring-[3px] focus:ring-ring/50"
      />
      <NamesButton
        type="submit"
        :label="joins ? t('tools.names.actions.mergeNow') : t('common.save')"
        variant="primary"
        :busy="busy"
        :disabled="!changed"
      />
      <NamesIconButton :icon="X" :label="t('common.cancel')" size="md" :icon-size="15" @click="handleCancel" />
    </form>
    <div
      v-if="warning || files > 0"
      ref="note"
      class="absolute -start-[11px] top-[calc(100%+8.5px)] z-30 w-[430px] rounded-lg border border-border bg-popover p-3 shadow-lg"
    >
      <div v-if="warning" role="status" class="flex items-start gap-2.5">
        <TriangleAlert :size="16" class="mt-0.5 shrink-0 text-[var(--pill-warning)]" aria-hidden="true" />
        <p class="text-[13px] leading-[1.5] text-foreground"><EmphasisText :text="warning" /></p>
      </div>
      <div
        v-if="files > 0"
        class="flex w-full items-center justify-between text-[13px] font-medium text-foreground"
        :class="warning ? 'mt-3 border-t border-border pt-3' : ''"
      >
        <span>{{ filesText }}</span>
        <ToggleSwitch v-model="updateFiles" :aria-label="filesText" />
      </div>
    </div>
  </div>
</template>
