import { computed, ref, shallowRef, type Ref } from 'vue'

export type PickedState = 'none' | 'some' | 'all'

/** Ticked rows. They stay ticked across pages, and "all matching" reaches past the page that is shown. */
export function usePicked<T, K>(shown: Readonly<Ref<readonly T[]>>, total: Readonly<Ref<number>>, keyOf: (item: T) => K) {
  const picked = shallowRef(new Map<K, T>())
  const allMatching = ref(false)

  const has = (item: T): boolean => allMatching.value || picked.value.has(keyOf(item))
  const count = computed(() => (allMatching.value ? total.value : picked.value.size))
  const items = computed(() => [...picked.value.values()])
  const pageState = computed<PickedState>(() => {
    const ticked = shown.value.filter(has).length
    if (ticked === 0) return 'none'
    return ticked === shown.value.length ? 'all' : 'some'
  })
  /** Only this page is ticked, all of it, and there is more behind it. */
  const canPickAll = computed(
    () => !allMatching.value && pageState.value === 'all' && picked.value.size === shown.value.length && total.value > shown.value.length,
  )

  function replace(entries: Iterable<T>): void {
    picked.value = new Map([...entries].map((item) => [keyOf(item), item]))
  }

  function toggle(item: T): void {
    if (allMatching.value) {
      allMatching.value = false
      replace(shown.value.filter((other) => keyOf(other) !== keyOf(item)))
      return
    }
    const next = new Map(picked.value)
    if (!next.delete(keyOf(item))) next.set(keyOf(item), item)
    picked.value = next
  }

  function togglePage(): void {
    if (pageState.value === 'all') {
      const shownKeys = new Set(shown.value.map(keyOf))
      const rest = allMatching.value ? [] : items.value.filter((item) => !shownKeys.has(keyOf(item)))
      allMatching.value = false
      replace(rest)
      return
    }
    replace([...items.value, ...shown.value])
  }

  function pickAllMatching(): void {
    allMatching.value = true
  }

  function clear(): void {
    allMatching.value = false
    if (picked.value.size > 0) picked.value = new Map()
  }

  return { allMatching, count, items, pageState, canPickAll, has, toggle, togglePage, pickAllMatching, clear }
}
