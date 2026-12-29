import { beforeEach, describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import { SHARED_VIEW_SCOPE, type ViewScopeId } from '@/lib/view-scope'
import { useViewDisplaySettings } from '../useViewDisplaySettings'

describe('useViewDisplaySettings', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('remembers sizes for a page with no entity id once, under the shared scope', async () => {
    const first = useViewDisplaySettings('statistics', ref<ViewScopeId | null>(SHARED_VIEW_SCOPE))
    first.coverSize.value = 222
    first.gridGap.value = 40
    await nextTick()

    expect(localStorage.getItem('bookorbit:coverSize:statistics:shared:portrait')).toBe('222')
    expect(localStorage.getItem('bookorbit:gridGap:statistics:shared:portrait')).toBe('40')

    const second = useViewDisplaySettings('statistics', ref<ViewScopeId | null>(SHARED_VIEW_SCOPE))
    expect(second.coverSize.value).toBe(222)
    expect(second.gridGap.value).toBe(40)
  })

  it('keeps a view with no scope on the global sizes and writes nothing of its own', async () => {
    const view = useViewDisplaySettings('library', ref<ViewScopeId | null>(null))
    view.coverSize.value = 199
    await nextTick()

    expect(Object.keys(localStorage).filter((key) => key.startsWith('bookorbit:coverSize:library'))).toEqual([])
  })
})
