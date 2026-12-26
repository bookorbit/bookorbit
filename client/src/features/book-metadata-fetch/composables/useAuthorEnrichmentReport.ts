import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { AuthorEnrichmentFailedPage } from '@bookorbit/types'
import { api } from '@/lib/api'

const LIMIT = 50

export function useAuthorEnrichmentReport() {
  const data = ref<AuthorEnrichmentFailedPage | null>(null)
  const loading = ref(false)
  const loadFailed = ref(false)
  const page = ref(1)
  const pageCount = computed(() => Math.ceil((data.value?.total ?? 0) / LIMIT))
  const controller = new AbortController()

  async function loadPage(requestedPage: number) {
    if (loading.value) return
    loading.value = true
    loadFailed.value = false
    page.value = requestedPage
    try {
      const res = await api(`/api/v1/authors/enrichment/failed?page=${requestedPage}&limit=${LIMIT}`, { signal: controller.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      data.value = await res.json()
    } catch {
      loadFailed.value = true
    } finally {
      loading.value = false
    }
  }

  function reload() {
    return loadPage(page.value)
  }

  function previousPage() {
    return loadPage(page.value - 1)
  }

  function nextPage() {
    return loadPage(page.value + 1)
  }

  onMounted(reload)
  onUnmounted(() => controller.abort())

  return { data, loading, loadFailed, page, pageCount, reload, previousPage, nextPage }
}
