<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave } from 'vue-router'
import { useMediaQuery } from '@vueuse/core'
import { toast } from 'vue-sonner'
import { ChevronLeft, X } from '@lucide/vue'
import { DialogContent, DialogDescription, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import type { UpdateIssueDatesResult } from '@bookorbit/types'
import LoadErrorPanel from '@/components/LoadErrorPanel.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import { useVirtualKeyboard } from '@/composables/useVirtualKeyboard'
import { useIssueDates } from '../../composables/useIssueDates'
import IssueDatesEditor from './IssueDatesEditor.vue'
import IssueDatesFooter from './IssueDatesFooter.vue'
import IssueDatesOffer from './IssueDatesOffer.vue'
import IssueDatesQuestion from './IssueDatesQuestion.vue'
import IssueDatesTable from './IssueDatesTable.vue'
import IssueDatesToolbar from './IssueDatesToolbar.vue'
import { SHEET_QUERY } from './styles'

const props = defineProps<{ open: boolean; seriesId: number; seriesName: string; libraryId: number | null }>()
const emit = defineEmits<{ 'update:open': [open: boolean]; saved: [result: UpdateIssueDatesResult] }>()

const { t } = useI18n()
const model = useIssueDates()
const { scope, allCount, undatedCount, total, questions, offered, ready, failed, isDirty, work, changes, version } = model
const stacked = useMediaQuery(SHEET_QUERY)
const { keyboardHeight } = useVirtualKeyboard()

const table = ref<InstanceType<typeof IssueDatesTable> | null>(null)
const selecting = ref(false)
const discardOpen = ref(false)
/** The issue open in the sheet's editor, by its place in the list. */
const editing = ref<number | null>(null)
let opener: HTMLElement | null = null

const editedRow = computed(() => {
  void version.value
  return stacked.value && editing.value !== null ? (model.rowAt(editing.value) ?? null) : null
})
const isSaving = computed(() => work.value?.kind === 'saving')
/** How the dated names are read without anyone having said so belongs to the list those names are in. */
const shownQuestions = computed(() =>
  questions.value.filter((question) => !question.isAssumed || scope.value === 'all' || model.answerOf(question) !== question.answer),
)
/** Keeps the window above a keyboard on the screen. */
const keyboardStyle = computed(() => {
  const keyboard = keyboardHeight.value
  if (keyboard === 0) return undefined
  if (stacked.value) return { bottom: `${keyboard}px`, height: `calc(100% - ${keyboard}px - 8px)` }
  return { top: `calc(50% - ${keyboard / 2}px)`, height: `min(760px, calc(100% - ${keyboard}px - 16px))` }
})

watch(
  () => [props.open, props.seriesId, props.libraryId] as const,
  ([open, seriesId, libraryId], before) => {
    selecting.value = discardOpen.value = false
    editing.value = null
    if (open) {
      if (!before?.[0]) opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
      void model.open(seriesId, libraryId)
    } else {
      finish()
    }
  },
  { immediate: true },
)
watch(stacked, () => {
  editing.value = null
  selecting.value = false
})

/** Tells the page about dates that were stored before a save broke off. */
function finish() {
  const stored = model.close()
  if (stored) emit('saved', stored)
}

function close() {
  discardOpen.value = false
  emit('update:open', false)
}

function requestClose() {
  if (isSaving.value) return
  if (isDirty.value) discardOpen.value = true
  else close()
}

function handleOpenChange(open: boolean) {
  if (!open) requestClose()
}

/** A click beside the window does not throw away what was entered, and Escape first leaves the issue that is open. */
function handleEscape(event: KeyboardEvent) {
  if (editing.value === null) return
  event.preventDefault()
  handleEditorDone()
}

function handleInteractOutside(event: Event) {
  if (isDirty.value || isSaving.value) event.preventDefault()
}

async function handleSave() {
  const result = await model.save()
  if (!result) return
  const description = result.skippedLocked > 0 ? t('magazines.dates.skipped', { count: result.skippedLocked }) : undefined
  toast.success(result.updated > 0 ? t('magazines.dates.saved', { count: result.updated }) : t('magazines.dates.savedAnswer'), { description })
  close()
}

async function handleReload() {
  if (model.failure.value !== 'gone') {
    model.failure.value = null
    void table.value?.load()
    return
  }
  const lost = await model.reloadAfterLoss()
  if (lost) toast.info(t('magazines.dates.failure.lost', { count: lost }))
}

function handleRetry() {
  void model.retry()
}

/** Goes to the first entry no one can read. It was typed in one of the two lists, so that list has it loaded. */
async function handleShowUnreadable() {
  const [bookId] = changes.value.unreadable
  if (bookId === undefined) return
  const find = () => model.loadedRows().find(([, row]) => row.bookId === bookId)?.[0]
  if (find() === undefined) await model.show(model.scope.value === 'all' ? 'undated' : 'all')
  const place = find()
  if (place === undefined) return
  await nextTick()
  if (stacked.value) editing.value = place
  else void table.value?.focusField(place, model.draftOf(bookId)?.date?.problem ? 'date' : 'number')
}

async function handleEdit(index: number) {
  if (index < 0 || index >= total.value) return
  if (!model.rowAt(index)) await model.ensure(index, index)
  editing.value = index
}

async function handleEditorDone() {
  const place = editing.value
  editing.value = null
  await nextTick()
  if (place !== null) table.value?.showRow(place)
}

function handleBeforeUnload(event: BeforeUnloadEvent) {
  if (props.open && (isDirty.value || isSaving.value)) event.preventDefault()
}

/** The browser's Back asks like the close button does. */
onBeforeRouteLeave(() => {
  if (!props.open || (!isDirty.value && !isSaving.value)) return true
  requestClose()
  return false
})
onDeactivated(() => {
  if (props.open) close()
})
onMounted(() => window.addEventListener('beforeunload', handleBeforeUnload))
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', handleBeforeUnload)
  model.close()
})

function handleDiscardCancel() {
  discardOpen.value = false
}

/** After a discard two windows close at once, and the one on top would give the keyboard back to a field that is no more. */
function handleCloseFocus(event: Event) {
  if (props.open) return
  event.preventDefault()
  requestAnimationFrame(() => opener?.isConnected && opener.focus())
}
</script>

<template>
  <DialogRoot :open="open" @update:open="handleOpenChange">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-[70] bg-scrim" />
      <DialogContent
        class="fixed inset-x-0 bottom-0 z-[70] flex h-[92%] flex-col overflow-hidden rounded-t-[18px] border border-border bg-card text-foreground shadow-xl focus-visible:outline-none min-[850px]:inset-x-auto min-[850px]:top-1/2 min-[850px]:bottom-auto min-[850px]:left-1/2 min-[850px]:h-[min(760px,calc(100svh-2rem))] min-[850px]:w-[min(1080px,calc(100%-2rem))] min-[850px]:-translate-x-1/2 min-[850px]:-translate-y-1/2 min-[850px]:rounded-[12px]"
        :style="keyboardStyle"
        @escape-key-down="handleEscape"
        @interact-outside="handleInteractOutside"
        @close-auto-focus="handleCloseFocus"
      >
        <header class="flex flex-none items-start gap-3 px-4 pt-3.5 pb-3 min-[850px]:px-[18px]">
          <button
            v-if="editedRow"
            type="button"
            class="-ms-1.5 grid size-8 shrink-0 place-items-center rounded-[8px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            :aria-label="t('magazines.dates.editor.back')"
            @click="handleEditorDone"
          >
            <ChevronLeft class="size-[17px] rtl:rotate-180" aria-hidden="true" />
          </button>
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-base leading-[22px] font-bold">{{ t('magazines.dates.title') }}</DialogTitle>
            <DialogDescription class="mt-0.5 text-[12.5px] leading-[18px] text-muted-foreground">
              {{ ready ? t('magazines.dates.summary', { name: seriesName, count: allCount, undated: undatedCount }) : seriesName }}
            </DialogDescription>
          </div>
          <button
            type="button"
            class="grid size-8 shrink-0 place-items-center rounded-[8px] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            :aria-label="t('common.close')"
            :disabled="isSaving"
            @click="requestClose"
          >
            <X class="size-[17px]" aria-hidden="true" />
          </button>
        </header>

        <LoadErrorPanel v-if="failed && !ready" class="flex-1" :message="t('magazines.dates.failure.open')" @retry="handleRetry" />
        <IssueDatesEditor
          v-else-if="editedRow && editing !== null"
          :row="editedRow"
          :index="editing"
          :model="model"
          @go="handleEdit"
          @done="handleEditorDone"
        />
        <template v-else>
          <div
            v-if="shownQuestions.length > 0 || offered.count > 0"
            class="flex max-h-[45%] flex-none flex-col gap-2 overflow-y-auto overscroll-contain px-4 pb-3 min-[850px]:px-[18px]"
            :inert="isSaving"
          >
            <IssueDatesQuestion v-for="question in shownQuestions" :key="question.shape" :question="question" :model="model" />
            <IssueDatesOffer v-if="offered.count > 0" :model="model" />
          </div>
          <IssueDatesToolbar v-model:selecting="selecting" :model="model" :stacked="stacked" :inert="isSaving" />
          <div v-if="!ready" class="min-h-0 flex-1 border-t border-border" role="status" :aria-label="t('common.loading')">
            <div
              v-for="line in 12"
              :key="line"
              class="flex h-[62px] items-center gap-[11px] border-b border-border px-4 min-[850px]:h-[46px] min-[850px]:px-[18px]"
            >
              <span class="h-[34px] w-6 rounded-[2px] bg-muted" /><span class="h-3 w-2/5 rounded bg-muted" />
            </div>
          </div>
          <p v-else-if="total === 0" class="min-h-0 flex-1 border-t border-border px-[18px] py-10 text-center text-[13px] text-muted-foreground">
            {{ allCount === 0 ? t('magazines.dates.empty') : t('magazines.dates.foot.complete') }}
          </p>
          <IssueDatesTable v-else ref="table" :model="model" :stacked="stacked" :selecting="selecting" :inert="isSaving" @open="handleEdit" />
          <IssueDatesFooter
            :model="model"
            @cancel="requestClose"
            @save="handleSave"
            @stop="model.stopSaving"
            @show-unreadable="handleShowUnreadable"
            @reload="handleReload"
          />
        </template>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>

  <ConfirmDialog
    :open="open && discardOpen"
    :title="t('magazines.dates.discard.title')"
    :description="t('magazines.dates.discard.description')"
    :confirm-label="t('magazines.dates.discard.confirm')"
    :cancel-label="t('magazines.dates.discard.keep')"
    @confirm="close"
    @cancel="handleDiscardCancel"
    @close-auto-focus="handleCloseFocus"
  />
</template>
