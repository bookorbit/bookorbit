<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { fetchNames, previewNameDelete } from '../../api/names'
import { useLatest } from '../composables/useLatest'
import { strong } from '../lib/emphasis'
import NameSuggestInput from './NameSuggestInput.vue'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesWarning from './NamesWarning.vue'

defineProps<{ phone: boolean; busy: boolean }>()
const emit = defineEmits<{ confirm: [name: string]; close: [] }>()

const { t } = useI18n()

const name = ref('')
const field = ref<InstanceType<typeof NameSuggestInput> | null>(null)
const wanted = computed(() => name.value.trim())

/** Blocking a genre that books have takes it off them, so the dialog says on how many it is. */
const { answer, pending } = useLatest(
  () => wanted.value || null,
  async (text, signal) => {
    const page = await fetchNames('genre', { filter: 'all', search: text, sort: 'name', order: 'asc', page: 1, pageSize: 200 }, signal)
    const ids = page.items.filter((row) => row.name.toLowerCase() === text.toLowerCase()).map((row) => row.id)
    return ids.length > 0 ? previewNameDelete('genre', { ids }, signal) : { names: 0, booksChanged: 0, files: 0 }
  },
)
const warning = computed(() =>
  answer.value && answer.value.booksChanged > 0
    ? t('tools.names.blocked.onBooks', { name: strong(wanted.value), count: answer.value.booksChanged })
    : '',
)

onMounted(() => field.value?.focus())

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (wanted.value && !pending.value) emit('confirm', wanted.value)
}
</script>

<template>
  <NamesDialog :title="t('tools.names.blocked.addTitle')" :lead="t('tools.names.blocked.addLead')" :phone="phone" :busy="busy" @close="handleClose">
    <NameSuggestInput ref="field" v-model="name" kind="genre" :label="t('tools.names.kind.genre')" @submit="handleConfirm" />
    <div v-if="warning" class="mt-3"><NamesWarning :text="warning" /></div>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="t('tools.names.blocked.confirm')"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :busy="busy"
        :disabled="!wanted || pending"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
