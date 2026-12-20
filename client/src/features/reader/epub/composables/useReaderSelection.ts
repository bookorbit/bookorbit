import { ref } from 'vue'
import type { SelectionDetail } from './useFoliateSelection'

export function useReaderSelection() {
  const visible = ref(false)
  const getAnchor = ref<SelectionDetail['getAnchor'] | null>(null)
  const text = ref('')
  const cfi = ref<string | null>(null)
  const selectionRange = ref<Range | null>(null)
  const overlappingAnnotationId = ref<number | null>(null)
  const showNoteDialog = ref(false)
  const noteText = ref('')

  function show(detail: SelectionDetail, overlappingId: number | null = null) {
    text.value = detail.text
    cfi.value = detail.cfi ?? null
    selectionRange.value = detail.range ?? null
    getAnchor.value = detail.getAnchor
    overlappingAnnotationId.value = overlappingId
    visible.value = true
  }

  function dismiss() {
    visible.value = false
    getAnchor.value = null
  }

  function openNoteDialog(initialNote = '') {
    noteText.value = initialNote
    showNoteDialog.value = true
    dismiss()
  }

  return { visible, getAnchor, text, cfi, selectionRange, overlappingAnnotationId, showNoteDialog, noteText, show, dismiss, openNoteDialog }
}
