import { onScopeDispose, ref, shallowRef, watch, type Ref, type WatchSource } from 'vue'

/**
 * Answers a question that changes while it is typed: waits for a pause, drops the answers that come
 * too late and keeps the last one on screen meanwhile. Null as the question means there is nothing to ask.
 */
export function useLatest<Q, A>(question: WatchSource<Q | null>, ask: (question: Q, signal: AbortSignal) => Promise<A>, waitMs = 200) {
  const answer: Ref<A | null> = shallowRef(null)
  const pending = ref(false)
  let running: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let first = true

  function stop(): void {
    clearTimeout(timer)
    running?.abort()
    running = null
  }

  async function run(current: Q): Promise<void> {
    const controller = new AbortController()
    running = controller
    try {
      const next = await ask(current, controller.signal)
      if (running === controller) answer.value = next
    } catch {
      if (running === controller) answer.value = null
    } finally {
      if (running === controller) pending.value = false
    }
  }

  watch(
    question,
    (next) => {
      stop()
      if (next === null) {
        answer.value = null
        pending.value = false
        first = true
        return
      }
      pending.value = true
      if (first) void run(next)
      else timer = setTimeout(() => void run(next), waitMs)
      first = false
    },
    { immediate: true },
  )
  onScopeDispose(stop)

  return { answer, pending }
}
