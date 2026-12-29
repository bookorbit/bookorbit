import { shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { formatNamesAddress, parseNamesAddress, sectionAddress, type NamesAddress } from '../lib/address'
import type { NamesSection } from '../lib/kinds'
import type { NameFilter } from '@bookorbit/types'

export const NAMES_ROUTE = 'tools-name-cleanup'

/**
 * The address bar is where the page keeps its state, so a reload, a shared link and the back button
 * all show the same thing. The page stays alive while another tool is open: its address is ignored
 * then, and put back when the page is opened again without one.
 */
export function useNamesAddress() {
  const route = useRoute()
  const router = useRouter()
  const address = shallowRef<NamesAddress>(parseNamesAddress(route.query))
  let away = false

  watch(
    () => [route.name, route.query] as const,
    ([name, query]) => {
      if (name !== NAMES_ROUTE) {
        away = true
        return
      }
      const returning = away
      away = false
      if (returning && Object.keys(query).length === 0) {
        void router.replace(locationOf({ ...address.value, openId: null }))
        return
      }
      address.value = parseNamesAddress(query)
    },
  )

  function locationOf(next: NamesAddress) {
    return { name: NAMES_ROUTE, query: formatNamesAddress(next) }
  }

  function sectionLocation(section: NamesSection) {
    return locationOf(sectionAddress(address.value, section))
  }

  /** Another kind, filter or open name is a step to come back from. Typing and turning pages are not. */
  function change(part: Partial<NamesAddress>, { step = false }: { step?: boolean } = {}): void {
    const next = locationOf({ ...address.value, ...part })
    void (step ? router.push(next) : router.replace(next))
  }

  function showFilter(filter: NameFilter): void {
    void router.push(locationOf(sectionAddress(address.value, address.value.section, filter)))
  }

  function showSection(section: NamesSection): void {
    void router.push(sectionLocation(section))
  }

  return { address, change, sectionLocation, showFilter, showSection }
}
