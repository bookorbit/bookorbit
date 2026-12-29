<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GitMerge, X } from '@lucide/vue'
import { isWrittenBetter, type EntityType, type NameId, type NameMergeGroup } from '@bookorbit/types'
import { previewNameMerge } from '../../api/names'
import { useLatest } from '../composables/useLatest'
import type { ChangeOptions } from '../composables/useNameChanges'
import { strong } from '../lib/emphasis'
import { inKeepingOrder, type MergeName } from '../lib/groups'
import NamePill from './NamePill.vue'
import NameSuggestInput from './NameSuggestInput.vue'
import NamesButton from './NamesButton.vue'
import NamesDialog from './NamesDialog.vue'
import NamesIconButton from './NamesIconButton.vue'
import NamesSwitchRow from './NamesSwitchRow.vue'
import NamesWarning from './NamesWarning.vue'

/** Makes several names one. Opened with a single name, it asks which other name that one joins. */
const props = defineProps<{
  kind: EntityType
  names: readonly MergeName[]
  /** The name to start with, where one was picked before the dialog opened. */
  keepId?: NameId | null
  /** Null when this user's merges are not remembered, so there is nothing to choose. */
  remember: boolean | null
  phone: boolean
  busy: boolean
}>()
const emit = defineEmits<{ confirm: [group: NameMergeGroup, options: ChangeOptions]; close: [] }>()

const { t } = useI18n()

const group = useId()
const names = ref(inKeepingOrder(props.names, props.kind))
const suggestedId = names.value[0]?.id ?? null
const single = computed(() => names.value.length === 1)
const picked = ref<NameId | null>(props.names.length === 1 ? null : (props.keepId ?? suggestedId))
const typed = ref('')
const updateFiles = ref(true)
const rememberIt = ref(props.remember ?? false)
const typedField = ref<InstanceType<typeof NameSuggestInput> | null>(null)

const wanted = computed(() => (picked.value === null ? typed.value.trim() : ''))
const keep = computed(() => names.value.find((entry) => entry.id === picked.value) ?? names.value[0])
const request = computed<NameMergeGroup | null>(() => {
  if (!keep.value || (picked.value === null && !wanted.value)) return null
  return { ids: names.value.map((entry) => entry.id), keepId: keep.value.id, ...(wanted.value ? { finalName: wanted.value } : {}) }
})

const { answer, pending } = useLatest(
  () => request.value,
  (next, signal) => previewNameMerge(props.kind, [next], signal),
)

const finalName = computed(() => wanted.value || (keep.value?.name ?? ''))
const existing = computed(() => (wanted.value ? (answer.value?.existing ?? null) : null))
/** A single name needs another one to join; a text nobody has would only rename it. */
const joinsNothing = computed(() => single.value && !existing.value)

const title = computed(() =>
  single.value
    ? t('tools.names.merge.titleOne', { name: names.value[0]!.name })
    : t(`tools.names.merge.title.${props.kind}`, { count: names.value.length }),
)
const lead = computed(() => {
  if (single.value) return t('tools.names.merge.leadOne')
  if (existing.value || !answer.value || !request.value) return ''
  const books = answer.value.books
  const name = strong(finalName.value)
  return wanted.value
    ? t('tools.names.merge.leadTyped', { books, name, count: names.value.length })
    : t('tools.names.merge.lead', { books, name, count: names.value.length - 1 })
})
const warning = computed(() =>
  existing.value && answer.value
    ? t('tools.names.merge.joins', {
        name: strong(existing.value.name),
        count: existing.value.bookCount,
        names: names.value.length + 1,
        books: answer.value.books,
      })
    : '',
)
const confirmText = computed(() => {
  if (existing.value) {
    const { name } = existing.value
    return t('tools.names.merge.into', { name: isWrittenBetter(wanted.value, name, props.kind) ? wanted.value : name })
  }
  if (single.value) return t('tools.names.actions.mergeNow')
  return props.phone ? t('tools.names.merge.confirmShort', { count: names.value.length }) : title.value
})
const showFiles = computed(() => !answer.value || answer.value.files > 0)
const filesHint = computed(() => (answer.value ? t('tools.names.filesHint.write', { count: answer.value.files }) : ''))

const taken = computed(() => names.value.map((entry) => entry.id))

onMounted(() => {
  if (single.value) typedField.value?.focus()
})

watch(typed, (value) => {
  if (value) picked.value = null
})

function handlePick(id: NameId) {
  picked.value = id
}

function handlePickTyped() {
  picked.value = null
  typedField.value?.focus()
}

function handleTypedFocus() {
  picked.value = null
}

function handleLeaveOut(id: NameId) {
  names.value = names.value.filter((entry) => entry.id !== id)
  if (picked.value === id) picked.value = names.value[0]?.id ?? null
}

function handleClose() {
  emit('close')
}

function handleConfirm() {
  if (!request.value || pending.value || joinsNothing.value) return
  emit('confirm', request.value, { updateFiles: (answer.value?.files ?? 0) > 0 && updateFiles.value, remember: rememberIt.value })
}
</script>

<template>
  <NamesDialog :title="title" :lead="lead" :phone="phone" :width="500" :busy="busy" @close="handleClose">
    <fieldset>
      <legend class="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{{ t('tools.names.columns.keep') }}</legend>
      <div class="mt-2 max-h-[45dvh] overflow-y-auto rounded-md border border-border">
        <template v-if="!single">
          <div
            v-for="entry in names"
            :key="entry.id"
            class="flex h-[41px] items-center gap-3 border-b border-border px-3"
            :class="picked === entry.id ? 'bg-primary/8' : ''"
          >
            <label class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-3">
              <input
                type="radio"
                :name="group"
                class="size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :checked="picked === entry.id"
                @change="handlePick(entry.id)"
              />
              <span class="min-w-0 flex-1 truncate text-sm font-medium text-foreground" :title="entry.name">{{ entry.name }}</span>
              <NamePill v-if="entry.id === suggestedId" :label="t('tools.names.merge.suggested')" tone="bg-success/12 text-success" />
              <span class="text-xs tabular-nums text-muted-foreground">{{ t('tools.names.bookCount', { count: entry.bookCount }) }}</span>
            </label>
            <NamesIconButton
              :icon="X"
              :label="t('tools.names.leaveOut', { name: entry.name })"
              :disabled="names.length <= 2"
              @click="handleLeaveOut(entry.id)"
            />
          </div>
        </template>
        <div class="flex h-[49px] items-center gap-3 px-3" :class="picked === null ? 'bg-primary/8' : ''" @focusin="handleTypedFocus">
          <input
            v-if="!single"
            type="radio"
            :name="group"
            class="size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :checked="picked === null"
            :aria-label="t('tools.names.merge.another')"
            @change="handlePickTyped"
          />
          <NameSuggestInput
            ref="typedField"
            v-model="typed"
            :kind="kind"
            :without="taken"
            :label="t('tools.names.merge.another')"
            :placeholder="t('tools.names.merge.another')"
            @submit="handleConfirm"
          />
        </div>
      </div>
    </fieldset>
    <div v-if="warning" class="mt-3"><NamesWarning :text="warning" /></div>
    <p v-else-if="single && wanted && !pending" class="mt-3 text-xs text-muted-foreground">{{ t('tools.names.merge.unknownName') }}</p>
    <div class="divide-y divide-border" :class="phone ? 'mt-2' : 'mt-3'">
      <NamesSwitchRow v-if="showFiles" v-model="updateFiles" :label="t('tools.names.updateFiles')" :hint="filesHint || '\u00a0'" />
      <NamesSwitchRow
        v-if="remember !== null"
        v-model="rememberIt"
        :label="t('tools.names.rememberIt')"
        :hint="t('tools.names.merge.rememberHint')"
      />
    </div>
    <template #footer>
      <NamesButton :label="t('common.cancel')" :size="phone ? 'touch' : 'lg'" :disabled="busy" @click="handleClose" />
      <NamesButton
        :label="confirmText"
        variant="primary"
        :size="phone ? 'touch' : 'lg'"
        :icon="single ? GitMerge : null"
        :busy="busy"
        :disabled="!request || joinsNothing"
        @click="handleConfirm"
      />
    </template>
  </NamesDialog>
</template>
