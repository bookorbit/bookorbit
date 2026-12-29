<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { SERIES_SORT_NAME_MAX_LENGTH, type SeriesDetail, type UpdateSeriesSortNameResult } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { formatLanguageName } from '@/i18n/formatters'
import { updateSeriesSortName } from '../api/series'

const props = defineProps<{ info: SeriesDetail }>()
const emit = defineEmits<{ saved: [result: UpdateSeriesSortNameResult] }>()
const { t } = useI18n()
const inputId = useId()
const input = ref<HTMLInputElement | null>(null)
const editButton = ref<InstanceType<typeof Button> | null>(null)
const draft = ref('')
const draftTouched = ref(false)
const editing = ref(false)
const saving = ref(false)
const error = ref(false)

watch(
  () => props.info.id,
  () => {
    editing.value = false
    draftTouched.value = false
    error.value = false
  },
)

const sourceLabel = computed(() => {
  const { sortNameSource, sortNameLanguage } = props.info
  return sortNameLanguage
    ? t('titleSorting.generatedWithLanguage', { language: formatLanguageName(sortNameLanguage) })
    : t(`titleSorting.source.${sortNameSource ?? 'auto'}`)
})

async function handleEdit() {
  draft.value = props.info.sortName ?? ''
  draftTouched.value = false
  error.value = false
  editing.value = true
  await nextTick()
  input.value?.focus()
}

async function handleCancel() {
  editing.value = false
  await nextTick()
  editButton.value?.$el.focus()
}

async function save(sortName: string | null) {
  if (saving.value || !props.info.canEditSortName) return
  saving.value = true
  error.value = false
  try {
    emit('saved', await updateSeriesSortName(props.info.id, { sortName }))
    toast.success(t('titleSorting.seriesSaved'))
    await handleCancel()
  } catch {
    error.value = true
  } finally {
    saving.value = false
  }
}

function handleDraftInput(event: Event) {
  draft.value = (event.target as HTMLInputElement).value
  draftTouched.value = true
}

function handleSave() {
  if (draftTouched.value) void save(draft.value.trim() || null)
}

function handleReset() {
  void save(null)
}
</script>

<template>
  <div v-if="info.sortNameSource" class="mt-1.5 text-xs">
    <form v-if="editing && info.canEditSortName" class="max-w-md space-y-1.5" :aria-busy="saving" @submit.prevent="handleSave">
      <label :for="inputId" class="font-medium text-foreground">{{ t('titleSorting.seriesLabel') }}</label>
      <input
        :id="inputId"
        ref="input"
        :value="draft"
        @input="handleDraftInput"
        :maxlength="SERIES_SORT_NAME_MAX_LENGTH"
        :aria-describedby="`${inputId}-source`"
        :disabled="saving"
        class="block h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p :id="`${inputId}-source`" class="text-muted-foreground">{{ sourceLabel }}</p>
      <p v-if="error" role="alert" class="text-destructive">{{ t('titleSorting.seriesSaveFailed') }}</p>
      <div class="flex flex-wrap gap-1.5">
        <Button type="submit" size="sm" :disabled="saving || !draftTouched">{{ t('common.save') }}</Button>
        <Button v-if="info.sortNameSource !== 'auto'" type="button" size="sm" variant="outline" :disabled="saving" @click="handleReset">
          {{ t('titleSorting.reset') }}
        </Button>
        <Button type="button" size="sm" variant="ghost" :disabled="saving" @click="handleCancel">{{ t('common.cancel') }}</Button>
      </div>
    </form>
    <div v-else class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span class="text-muted-foreground">{{ t('titleSorting.seriesLabel') }}</span>
      <bdi class="min-w-0 wrap-anywhere text-foreground">{{ info.sortName }}</bdi>
      <span class="text-muted-foreground">{{ sourceLabel }}</span>
      <Button v-if="info.canEditSortName" ref="editButton" type="button" size="sm" variant="ghost" class="h-auto px-1.5 py-0.5" @click="handleEdit">
        {{ t('titleSorting.editSeries') }}
      </Button>
    </div>
  </div>
</template>
