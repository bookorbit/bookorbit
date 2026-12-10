import { api } from '@/lib/api'

/** Distinct chip suggestions for one list custom metadata field. */
export function useCustomFieldValueSearch(fieldId: number) {
  async function search(q: string): Promise<string[]> {
    if (!q.trim()) return []
    const res = await api(`/api/v1/custom-metadata/fields/${fieldId}/values?q=${encodeURIComponent(q)}`)
    if (!res.ok) return []
    return (await res.json()) as string[]
  }
  return { search }
}

/** Stable search fn map for table cells that edit many list custom columns. */
export function createCustomFieldValueSearcher() {
  const cache = new Map<number, (q: string) => Promise<string[]>>()
  return function searchForField(fieldId: number): (q: string) => Promise<string[]> {
    let search = cache.get(fieldId)
    if (!search) {
      search = useCustomFieldValueSearch(fieldId).search
      cache.set(fieldId, search)
    }
    return search
  }
}
