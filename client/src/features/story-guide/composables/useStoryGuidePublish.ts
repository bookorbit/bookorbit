import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { STORY_GUIDE_IMPORT_MAX_BYTES } from '@bookorbit/types'

import { useAuth } from '@/features/auth/composables/useAuth'
import { formatDateTime } from '@/i18n/formatters'
import { copyDeferredText, copyToClipboard } from '@/lib/clipboard'
import { downloadStoryGuideFile } from '../api/story-guide-files.api'
import { GUIDE_HUB_ORIGIN, guideHubBookKey, guideHubGuideLink, guideHubStorageKey, useGuideHubFrame } from '../lib/story-guide-hub'

export function useStoryGuidePublish(props: { bookId: number; fileId: number | null; builtAt: string }) {
  const { user } = useAuth()
  const frame = ref<HTMLIFrameElement | null>(null)
  const hub = useGuideHubFrame(frame)

  type Connection = { grant: string; login: string }
  type Pair = { id: string; proof: string }
  type Publication = { id: string; state: 'public' | 'held' }
  type Problem = 'unavailable' | 'expired' | 'tooLarge' | 'refused' | 'captcha' | 'rateLimited' | 'exists'

  const connection = ref<Connection | null>(null)
  const pair = ref<Pair | null>(null)
  const publication = ref<Publication | null>(null)
  const working = ref(false)
  const connecting = ref(false)
  const copied = ref(false)
  const showLink = ref(false)
  const problem = ref<Problem | null>(null)
  const retryAt = ref<number | null>(null)
  const retryTime = computed(() => (retryAt.value === null ? '' : formatDateTime(retryAt.value)))
  const userStorage = computed(() => (user.value ? guideHubStorageKey(user.value.id) : null))
  const bookKey = computed(() => guideHubBookKey(props.bookId, props.fileId, props.builtAt))
  const connectLink = computed(() => {
    if (!pair.value) return ''
    const address = new URL('/bookorbit/connect', GUIDE_HUB_ORIGIN)
    address.searchParams.set('pair', pair.value.id)
    return address.href
  })
  const guideLink = computed(() => (publication.value?.state === 'public' ? guideHubGuideLink(publication.value.id) : ''))
  let generation = 0
  let poll = 0
  let copyFeedbackTimer = 0
  let exportRequest: AbortController | null = null

  function loadStorage() {
    const empty = { connection: null, guides: {} }
    if (!userStorage.value) return empty
    try {
      const saved = JSON.parse(localStorage.getItem(userStorage.value) ?? 'null')
      if (!saved || typeof saved !== 'object') return empty
      return { connection: saved.connection ?? null, guides: saved.guides ?? {} } as {
        connection: Connection | null
        guides: Record<string, Publication>
      }
    } catch {
      return empty
    }
  }

  function save() {
    if (!userStorage.value) return
    const guides = loadStorage().guides as Record<string, Publication>
    delete guides[bookKey.value]
    if (publication.value) guides[bookKey.value] = publication.value
    try {
      localStorage.setItem(
        userStorage.value,
        JSON.stringify({ connection: connection.value, guides: Object.fromEntries(Object.entries(guides).slice(-60)) }),
      )
    } catch {
      // The current card can still share when browser storage is disabled.
    }
  }

  function forgetConnection() {
    connection.value = null
    publication.value = null
    pair.value = null
    showCopyFeedback(false)
    problem.value = 'expired'
    save()
  }

  function reset() {
    generation++
    exportRequest?.abort()
    window.clearTimeout(poll)
    window.clearTimeout(copyFeedbackTimer)
    hub.reset()
    connecting.value = false
    working.value = false
    pair.value = null
    problem.value = null
    retryAt.value = null
    copied.value = false
    showLink.value = false
  }

  function showCopyFeedback(didCopy: boolean) {
    window.clearTimeout(copyFeedbackTimer)
    copied.value = didCopy
    showLink.value = !didCopy && !!guideLink.value
    if (didCopy) {
      copyFeedbackTimer = window.setTimeout(() => {
        copied.value = false
      }, 3000)
    }
  }

  function setRateLimit(seconds?: number) {
    retryAt.value =
      typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400
        ? Math.ceil((Date.now() + seconds * 1000) / 60_000) * 60_000
        : null
    problem.value = 'rateLimited'
  }

  function queueStatus(delay = 20_000) {
    window.clearTimeout(poll)
    poll = window.setTimeout(() => void refreshStatus(), delay)
  }

  async function refreshStatus() {
    if (!publication.value || !connection.value || working.value) return
    const current = generation
    const reply = await hub.request({ kind: 'status', guide: publication.value.id, grant: connection.value.grant })
    if (current !== generation || !publication.value) return
    if (reply.status === 401) {
      forgetConnection()
    } else if (reply.data?.state === 'gone') {
      publication.value = null
      showCopyFeedback(false)
      save()
    } else if (reply.data?.state === 'public') {
      publication.value = { ...publication.value, state: 'public' }
      save()
    } else if (reply.data?.state === 'held') {
      publication.value = { ...publication.value, state: 'held' }
      showCopyFeedback(false)
      save()
      queueStatus()
    } else if (publication.value.state === 'held') {
      queueStatus()
    }
  }

  watch(
    [userStorage, bookKey],
    () => {
      reset()
      const saved = loadStorage()
      connection.value = saved.connection
      const previous = (saved.guides as Record<string, Publication>)[bookKey.value]
      publication.value = connection.value && previous && /^[a-z0-9]{10}$/.test(previous.id) ? previous : null
      if (publication.value) queueStatus(0)
    },
    { immediate: true },
  )
  onBeforeUnmount(reset)

  async function prepareConnection() {
    const current = generation
    working.value = true
    problem.value = null
    const reply = await hub.request({ kind: 'start' })
    if (current !== generation) return
    working.value = false
    if (reply.status === 200 && reply.data?.pair && reply.data.proof) {
      pair.value = { id: reply.data.pair, proof: reply.data.proof }
    } else if (reply.status === 429) {
      setRateLimit(reply.retryAfter)
    } else {
      problem.value = 'unavailable'
    }
  }

  function handleConnect() {
    if (connecting.value) return
    connecting.value = true
    problem.value = null
    void checkConnection()
  }

  async function checkConnection() {
    if (!pair.value) return
    const current = generation
    const reply = await hub.request({ kind: 'redeem', pair: pair.value.id, proof: pair.value.proof })
    if (current !== generation) return
    if (reply.status === 202) {
      poll = window.setTimeout(() => void checkConnection(), 4_000)
      return
    }
    connecting.value = false
    pair.value = null
    if (reply.status === 200 && reply.data?.grant && reply.data.login) {
      connection.value = { grant: reply.data.grant, login: reply.data.login }
      save()
    } else if (reply.status === 429) {
      setRateLimit(reply.retryAfter)
    } else {
      problem.value = reply.status === 410 ? 'expired' : 'unavailable'
    }
  }

  /**
   * The hub answers 409 when it already has the guide, or one like it. The status call tells whose it
   * is: the caller's own guide becomes this card's, anybody else's is only reported, since the hub
   * does not say whether its page is public yet.
   */
  async function settleRefusal(grant: string, existing: string | undefined): Promise<string | null> {
    const current = generation
    const id = existing?.match(/^\/guides\/([a-z0-9]{10})$/)?.[1]
    if (!id) {
      problem.value = 'exists'
      return null
    }
    const reply = await hub.request({ kind: 'status', guide: id, grant })
    if (current !== generation) return null
    const state = reply.data?.state
    if (reply.status === 401) {
      forgetConnection()
    } else if (state === 'public' || state === 'held') {
      publication.value = { id, state }
      save()
      if (state === 'held') queueStatus()
      return guideLink.value || null
    } else {
      problem.value = 'exists'
    }
    return null
  }

  async function publish(grant: string): Promise<string | null> {
    const current = generation
    const controller = new AbortController()
    exportRequest = controller
    try {
      const file = await downloadStoryGuideFile(props.bookId, props.fileId, 'skip', controller.signal)
      if (current !== generation) return null
      if (file.size > STORY_GUIDE_IMPORT_MAX_BYTES) {
        problem.value = 'tooLarge'
        return null
      }
      const { status, data, retryAfter } = await hub.request({ kind: 'publish', grant, file })
      if (current !== generation) return null
      if (status === 401) {
        forgetConnection()
      } else if (status === 200 && data?.guide && /^[a-z0-9]{10}$/.test(data.guide.id) && (data.public || data.underReview)) {
        publication.value = { id: data.guide.id, state: data.public ? 'public' : 'held' }
        save()
        if (!data.public) queueStatus()
        return guideLink.value || null
      } else if (status === 409) {
        return await settleRefusal(grant, data?.existing)
      } else if (status === 413) {
        problem.value = 'tooLarge'
      } else if (status === 428 || status === 403) {
        problem.value = 'captcha'
      } else if (status === 429) {
        setRateLimit(retryAfter)
      } else {
        problem.value = status >= 500 ? 'unavailable' : 'refused'
      }
    } catch {
      if (current === generation) problem.value = 'unavailable'
    } finally {
      if (current === generation) {
        exportRequest = null
        working.value = false
      }
    }
    return null
  }

  async function handlePublish() {
    if (!userStorage.value || working.value || pair.value) return
    if (!connection.value) {
      await prepareConnection()
      return
    }
    working.value = true
    problem.value = null
    const current = generation
    const link = publish(connection.value.grant)
    const didCopy = (await copyDeferredText(link)) || (await copyToClipboard((await link) ?? ''))
    if (current !== generation) return
    showCopyFeedback(didCopy && !!guideLink.value)
  }

  async function handleCopy() {
    if (!guideLink.value) return
    const current = generation
    const didCopy = await copyToClipboard(guideLink.value)
    if (current !== generation) return
    showCopyFeedback(didCopy && !!guideLink.value)
  }

  return {
    frame,
    frameAddress: hub.address,
    challenge: hub.challenge,
    userStorage,
    connection,
    publication,
    pair,
    working,
    connecting,
    copied,
    showLink,
    problem,
    retryTime,
    connectLink,
    guideLink,
    handlePublish,
    handleConnect,
    handleCopy,
  }
}
