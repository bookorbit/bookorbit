import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { computed, defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import type { SmartScope } from '@bookorbit/types'
import { useSmartScopeListRefresh } from '../useSmartScopeListRefresh'

const scopes = ref<Pick<SmartScope, 'id' | 'bookCount'>[]>([])
const scopeId = ref(1)
const onPage = ref(true)
const reload = vi.fn<() => void>()

const ScopePage = defineComponent({
  setup() {
    useSmartScopeListRefresh(
      computed(() => scopes.value.find((scope) => scope.id === scopeId.value) as SmartScope | undefined),
      reload,
    )
    return () => h('div')
  },
})

let wrapper: VueWrapper

async function leave() {
  onPage.value = false
  await nextTick()
}

async function comeBack() {
  onPage.value = true
  await nextTick()
}

async function recount(id: number, bookCount: number) {
  scopes.value.find((scope) => scope.id === id)!.bookCount = bookCount
  await nextTick()
}

describe('useSmartScopeListRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    reload.mockReset()
    scopes.value = [
      { id: 1, bookCount: 42 },
      { id: 2, bookCount: 7 },
    ]
    scopeId.value = 1
    onPage.value = true
    wrapper = mount(() => h(KeepAlive, () => (onPage.value ? h(ScopePage) : h('span'))))
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('reloads once on return when the count moved while away', async () => {
    await leave()
    await recount(1, 41)
    await recount(1, 40)
    expect(reload).not.toHaveBeenCalled()

    await comeBack()
    expect(reload).toHaveBeenCalledOnce()

    await leave()
    await comeBack()
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads for a count that lands just after returning', async () => {
    await leave()
    await comeBack()
    await vi.advanceTimersByTimeAsync(500)
    await recount(1, 41)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('leaves the list alone while the reader is on the page', async () => {
    await recount(1, 41)
    await leave()
    await comeBack()
    await vi.advanceTimersByTimeAsync(3_000)
    await recount(1, 40)
    expect(reload).not.toHaveBeenCalled()
  })

  it('ignores other scopes, and a page that only switched scope', async () => {
    await leave()
    await recount(2, 8)
    await comeBack()
    scopeId.value = 2
    await nextTick()
    expect(reload).not.toHaveBeenCalled()
  })
})
