import { computed, ref, watch, type Ref } from 'vue'
import type { EntityType, NameId } from '@bookorbit/types'
import { previewNameMerge } from '../../api/names'
import { useLatest } from './useLatest'

/**
 * What a new name would do, asked while it is typed: how many books and files it touches, and whether
 * it is taken already, which makes the rename a merge.
 */
export function useRenamePreview(kind: Readonly<Ref<EntityType>>, name: Readonly<Ref<{ id: NameId; name: string }>>, typed: Readonly<Ref<string>>) {
  const wanted = computed(() => typed.value.trim())
  const changed = computed(() => wanted.value !== '' && wanted.value !== name.value.name)
  const { answer, pending } = useLatest(
    () => (changed.value ? wanted.value : null),
    (finalName, signal) => previewNameMerge(kind.value, [{ ids: [name.value.id], keepId: name.value.id, finalName }], signal),
  )
  const joins = computed(() => (changed.value ? (answer.value?.existing ?? null) : null))
  const files = computed(() => (changed.value ? (answer.value?.files ?? 0) : 0))
  const books = computed(() => answer.value?.books ?? 0)

  const updateFiles = ref(true)
  let waiting = false

  /** Runs the save once it is known what it does. One that turns out to be a merge is shown first. */
  function submit(save: () => void): void {
    if (!changed.value) return
    if (!pending.value) {
      save()
      return
    }
    if (waiting) return
    waiting = true
    const stop = watch(pending, (busy) => {
      if (busy) return
      stop()
      waiting = false
      if (changed.value && !joins.value) save()
    })
  }

  return { wanted, changed, joins, files, books, updateFiles, submit }
}
