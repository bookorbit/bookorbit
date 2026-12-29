<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { SeriesSummary, SeriesVolumeSlot } from '@bookorbit/types'
import { seriesRowFacts } from '../lib/series-summary'
import { ladderNumberToken } from '../lib/series-unit-label'
import { segmentsFromCounts, type StatusSegment } from '../lib/status-segments'
import StatusTrack from './StatusTrack.vue'

/**
 * One segment per volume the series should have: read, in progress, in the library unread, or
 * missing. This is the list's answer to "how far am I, and what am I short of" - the question the
 * old percentage bar could not express, since a percentage cannot show a hole. A magazine has no
 * ladder, so its bars are its counts.
 */
const props = withDefaults(
  defineProps<{
    series: SeriesSummary
    maxSegmentWidth?: number
    align?: 'start' | 'center'
  }>(),
  { maxSegmentWidth: 26, align: 'start' },
)

const { t } = useI18n()

const facts = computed(() => seriesRowFacts(props.series))
const isMagazine = computed(() => props.series.kind === 'periodical')

/** Issues of a magazine by how far they were read; its own counts cannot run past its total. */
const issueCounts = computed(() => {
  const { ownedTotal, readTotal, readingVolumes } = facts.value
  const read = Math.min(readTotal, ownedTotal)
  const reading = Math.min(readingVolumes, ownedTotal - read)
  return { read, reading, unread: ownedTotal - read - reading }
})

const segments = computed<StatusSegment[]>(() =>
  isMagazine.value
    ? segmentsFromCounts(issueCounts.value)
    : props.series.volumes.map((slot, i) => ({
        key: `${slot.volumeIndex ?? ''}-${slot.index ?? 'x'}-${slot.bookId ?? i}`,
        status: slot.status,
        title: segmentTitle(slot),
      })),
)

const label = computed(() => {
  const { read, reading, unread } = isMagazine.value
    ? issueCounts.value
    : {
        read: facts.value.readVolumes,
        reading: facts.value.readingVolumes,
        unread: facts.value.ownedVolumes - facts.value.readVolumes - facts.value.readingVolumes,
      }
  const parts = [t('series.track.readCount', { count: read })]
  if (reading > 0) parts.push(t('series.track.readingCount', { count: reading }))
  if (unread > 0) parts.push(t('series.track.unreadCount', { count: unread }))
  if (props.series.gapCount > 0) parts.push(t('series.track.missingCount', { count: props.series.gapCount }))
  return parts.join(', ')
})

function segmentTitle(slot: SeriesVolumeSlot): string {
  const index = slot.index ?? slot.seriesIndex
  const number = index === undefined ? null : ladderNumberToken(t, index, props.series.unitCounts, slot.volumeIndex)
  if (slot.status === 'missing') return t('series.track.slotMissing', { number: number ?? '' }).trim()
  const name = slot.title ?? t('series.track.untitled')
  return [number, name].filter(Boolean).join(' ')
}
</script>

<template>
  <StatusTrack :segments="segments" :label="label" :max-segment-width="maxSegmentWidth" :align="align" />
</template>
