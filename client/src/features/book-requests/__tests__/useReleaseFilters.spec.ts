// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { ref } from 'vue'
import type { ReleaseCandidateItem } from '@bookorbit/types'

import { useReleaseFilters } from '../composables/useReleaseFilters'

function release(overrides: Partial<ReleaseCandidateItem> = {}): ReleaseCandidateItem {
  return {
    indexerId: 1,
    indexerName: 'jackett',
    guid: 'g1',
    title: 'Dune',
    infoUrl: null,
    sizeBytes: null,
    seeders: null,
    leechers: null,
    format: null,
    formats: [],
    language: null,
    narrators: [],
    series: [],
    abridged: null,
    dramatized: false,
    grabs: null,
    hasCover: false,
    fileCount: null,
    freeleech: false,
    vipOnly: false,
    alreadyGrabbed: false,
    publishedAt: null,
    audio: null,
    score: 50,
    tier: null,
    tierName: null,
    profileMismatch: null,
    reasons: [],
    ...overrides,
  }
}

function guids(list: readonly ReleaseCandidateItem[]): string[] {
  return list.map((entry) => entry.guid)
}

describe('useReleaseFilters', () => {
  it('keeps ranking and filtering identical when bibliography is present', () => {
    const items = [release({ guid: 'low', score: 40, formats: ['pdf'] }), release({ guid: 'high', score: 90, formats: ['epub'] })]
    const legacy = useReleaseFilters(ref(items))
    const rich = useReleaseFilters(
      ref(items.map((item) => ({ ...item, bookTitle: 'Pride and Prejudice', author: 'Jane Austen', sourceIdentifier: 'ASIN:B00FIXTURE1' }))),
    )
    expect(guids(rich.visibleReleases.value)).toEqual(guids(legacy.visibleReleases.value))
    legacy.selectFormat('EPUB')
    rich.selectFormat('EPUB')
    expect(guids(rich.visibleReleases.value)).toEqual(['high'])
    expect(guids(rich.visibleReleases.value)).toEqual(guids(legacy.visibleReleases.value))
  })

  it('shows everything until a filter is chosen', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'a' }), release({ guid: 'b' })]))

    expect(filters.hasFilter.value).toBe(false)
    expect(guids(filters.visibleReleases.value)).toEqual(['a', 'b'])
  })

  /** A profile ranks releases before any explicit ordering does; sorting reorders within a tier. */
  it('keeps tier ahead of the sorted axis', () => {
    const filters = useReleaseFilters(
      ref([release({ guid: 'untiered-huge', tier: null, sizeBytes: 900 }), release({ guid: 'tiered-small', tier: 1, sizeBytes: 100 })]),
    )

    filters.selectSort('size')

    expect(guids(filters.visibleReleases.value)).toEqual(['tiered-small', 'untiered-huge'])
  })

  it('sorts an axis a release states nothing on to the bottom', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'silent', seeders: null }), release({ guid: 'seeded', seeders: 3 })]))

    filters.selectSort('seeders')

    expect(guids(filters.visibleReleases.value)).toEqual(['seeded', 'silent'])
  })

  it('offers no sort axis that nothing in the list varies on', () => {
    const filters = useReleaseFilters(ref([release({ seeders: null, sizeBytes: null, publishedAt: null, audio: null })]))

    expect(filters.availableSortKeys.value).toEqual(['score'])
  })

  /** A second click on the active chip is how the filter is taken off again. */
  it('toggles a chip off when it is picked twice', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'a', formats: ['epub'] }), release({ guid: 'b', formats: ['mobi'] })]))

    filters.selectFormat('EPUB')
    expect(guids(filters.visibleReleases.value)).toEqual(['a'])

    filters.selectFormat('EPUB')
    expect(filters.hasFilter.value).toBe(false)
    expect(guids(filters.visibleReleases.value)).toEqual(['a', 'b'])
  })

  /**
   * The reason facets are counted against every filter but their own: a chip that counted itself
   * would drop to one option the moment it was used, and there would be no way back to the others.
   */
  it('counts a facet against the other filters but not against itself', () => {
    const filters = useReleaseFilters(
      ref([
        release({ guid: 'a', formats: ['epub'], language: 'en' }),
        release({ guid: 'b', formats: ['mobi'], language: 'en' }),
        release({ guid: 'c', formats: ['epub'], language: 'fr' }),
      ]),
    )

    filters.selectFormat('EPUB')

    expect(filters.formatFacets.value.map((facet) => facet.value).sort()).toEqual(['EPUB', 'MOBI'])
    expect(filters.languageFacets.value.map((facet) => facet.count)).toEqual([1, 1])
  })

  /** A pack holding two recordings belongs under both readers, as a release in three formats counts under each. */
  it('counts a release under every reader it names and narrows to one reader', () => {
    const filters = useReleaseFilters(
      ref([
        release({ guid: 'serkis', narrators: ['Andy Serkis'] }),
        release({ guid: 'inglis', narrators: ['Rob Inglis'] }),
        release({ guid: 'pack', narrators: ['Rob Inglis', 'Andy Serkis'] }),
        release({ guid: 'unnamed', narrators: [] }),
      ]),
    )

    expect(filters.narratorFacets.value).toEqual([
      { value: 'Andy Serkis', count: 2 },
      { value: 'Rob Inglis', count: 2 },
    ])

    filters.selectNarrator('Rob Inglis')

    expect(filters.hasFilter.value).toBe(true)
    expect(guids(filters.visibleReleases.value)).toEqual(['inglis', 'pack'])
    expect(filters.narratorFacets.value.map((facet) => facet.value)).toEqual(['Andy Serkis', 'Rob Inglis'])

    filters.clearFilters()

    expect(filters.narrator.value).toBeNull()
    expect(guids(filters.visibleReleases.value)).toEqual(['serkis', 'inglis', 'pack', 'unnamed'])
  })

  /** A pack is keyed by the run it holds, so choosing book 3 leaves out the pack that also holds it. */
  it('counts a release under every series it names and narrows to one', () => {
    const filters = useReleaseFilters(
      ref([
        release({ guid: 'three', series: [{ name: 'Love at Stake', position: '3' }] }),
        release({
          guid: 'pack',
          series: [
            { name: 'Love at Stake', position: '1-16' },
            { name: 'Vampire Universe', position: null },
          ],
        }),
        release({ guid: 'other', series: [{ name: 'Vampire Universe', position: null }] }),
        release({ guid: 'none' }),
      ]),
    )

    expect(filters.seriesFacets.value).toEqual([
      { value: 'Vampire Universe', count: 2 },
      { value: 'Love at Stake #3', count: 1 },
      { value: 'Love at Stake 1-16', count: 1 },
    ])

    filters.selectSeries('Love at Stake #3')
    expect(filters.hasFilter.value).toBe(true)
    expect(guids(filters.visibleReleases.value)).toEqual(['three'])

    filters.selectSeries('Love at Stake #3')
    expect(filters.series.value).toBeNull()

    filters.selectSeries('Vampire Universe')
    filters.clearFilters()
    expect(filters.series.value).toBeNull()
    expect(guids(filters.visibleReleases.value)).toEqual(['three', 'pack', 'other', 'none'])
  })

  /** Unknown is not abridged: only a release the source says is abridged is hidden. */
  it('hides an abridged or a dramatized release on request, and counts each', () => {
    const filters = useReleaseFilters(
      ref([
        release({ guid: 'full', abridged: false }),
        release({ guid: 'unstated', abridged: null }),
        release({ guid: 'short', abridged: true }),
        release({ guid: 'cast', dramatized: true }),
      ]),
    )

    expect(filters.abridgedCount.value).toBe(1)
    expect(filters.dramatizedCount.value).toBe(1)
    expect(filters.allAbridged.value).toBe(false)
    expect(filters.allDramatized.value).toBe(false)

    filters.toggleHideAbridged()
    expect(filters.hasFilter.value).toBe(true)
    expect(guids(filters.visibleReleases.value)).toEqual(['full', 'unstated', 'cast'])

    filters.toggleHideDramatized()
    expect(guids(filters.visibleReleases.value)).toEqual(['full', 'unstated'])

    filters.clearFilters()
    expect(filters.hideAbridged.value).toBe(false)
    expect(filters.hideDramatized.value).toBe(false)
    expect(filters.hasFilter.value).toBe(false)
  })

  it('knows when every release is dramatized', () => {
    expect(useReleaseFilters(ref([release({ dramatized: true }), release({ guid: 'b', dramatized: true })])).allDramatized.value).toBe(true)
    expect(useReleaseFilters(ref([])).allDramatized.value).toBe(false)
  })

  it('sorts by completed downloads only where a source counts them, uncounted last', () => {
    const silent = useReleaseFilters(ref([release({ guid: 'a', grabs: null })]))
    expect(silent.availableSortKeys.value).not.toContain('grabs')

    const filters = useReleaseFilters(
      ref([
        release({ guid: 'unknown', grabs: null, score: 90 }),
        release({ guid: 'few', grabs: 2, score: 80 }),
        release({ guid: 'many', grabs: 900, score: 70 }),
      ]),
    )
    expect(filters.availableSortKeys.value).toContain('grabs')

    filters.selectSort('grabs')
    expect(guids(filters.visibleReleases.value)).toEqual(['many', 'few', 'unknown'])
  })

  /** Two releases the server could not separate are put in the order of how many people finished them. */
  it('breaks a tie on score and seeders by completed downloads', () => {
    const filters = useReleaseFilters(
      ref([release({ guid: 'quiet', score: 70, seeders: 5, grabs: 3 }), release({ guid: 'proven', score: 70, seeders: 5, grabs: 400 })]),
    )

    expect(guids(filters.visibleReleases.value)).toEqual(['proven', 'quiet'])
  })

  it('offers a bitrate floor only where it would separate the list', () => {
    const filters = useReleaseFilters(
      ref([
        release({
          guid: 'low',
          audio: { bitrateKbps: 64, bitrateMode: null, channels: null, samplingRateHz: null, durationSeconds: null, chapterCount: null },
        }),
        release({
          guid: 'high',
          audio: { bitrateKbps: 128, bitrateMode: null, channels: null, samplingRateHz: null, durationSeconds: null, chapterCount: null },
        }),
      ]),
    )

    // 64 would keep both rows and 128 keeps one, so only the step that narrows anything is offered.
    expect(filters.bitrateFacets.value.map((facet) => facet.step)).toEqual([96, 128])
  })

  it('marks a best match only in unfiltered score order', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'a', formats: ['epub'] }), release({ guid: 'b', formats: ['epub'] })]))

    expect(filters.marksBest.value).toBe(true)

    filters.selectFormat('EPUB')
    expect(filters.marksBest.value).toBe(false)
  })

  it('counts how many others tied with the release it hoisted', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'a', score: 70 }), release({ guid: 'b', score: 70 }), release({ guid: 'c', score: 40 })]))

    expect(filters.tiedWithBest.value).toBe(1)
  })

  it('puts every chip back and returns to score order on reset', () => {
    const filters = useReleaseFilters(ref([release({ guid: 'a', formats: ['epub'], sizeBytes: 10 })]))

    filters.selectFormat('EPUB')
    filters.selectSort('size')
    filters.resetFilters()

    expect(filters.hasFilter.value).toBe(false)
    expect(filters.sortKey.value).toBe('score')
  })
})
