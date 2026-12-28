import { computed, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import type { EntityType, NameDetail } from '@bookorbit/types'
import { NamesError, fetchNameDetail } from '../../api/names'
import { kindOf, type NamesAddress } from '../lib/address'

export interface OpenName extends NameDetail {
  kind: EntityType
}

/** The name in the side panel. A name that is gone closes the panel by itself. */
export function useNameDetail(address: Readonly<Ref<NamesAddress>>, close: () => void) {
  const loaded = shallowRef<OpenName | null>(null)
  const failed = ref(false)
  let running: AbortController | null = null

  const target = computed(() => {
    const kind = kindOf(address.value.section)
    const id = address.value.openId
    return kind && id !== null ? { kind, id } : null
  })
  const detail = computed(() => {
    const open = target.value
    return open && loaded.value?.kind === open.kind && loaded.value.id === open.id ? loaded.value : null
  })

  async function load(): Promise<void> {
    running?.abort()
    const open = target.value
    if (!open) return
    const current = new AbortController()
    running = current
    failed.value = false
    try {
      const next = await fetchNameDetail(open.kind, open.id, current.signal)
      if (running === current) loaded.value = { ...next, kind: open.kind }
    } catch (error) {
      if (running !== current) return
      if (error instanceof NamesError && error.status === 404) close()
      else failed.value = true
    }
  }

  watch(
    () => (target.value ? JSON.stringify([target.value.kind, target.value.id]) : null),
    () => void load(),
    { immediate: true },
  )
  onScopeDispose(() => running?.abort())

  return { target, detail, failed, load }
}
