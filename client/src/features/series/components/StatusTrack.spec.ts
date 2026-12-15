import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { segmentsFromCounts } from '../lib/status-segments'
import StatusTrack from './StatusTrack.vue'

describe('StatusTrack', () => {
  it('is one labelled picture with a bar per segment', () => {
    const wrapper = mount(StatusTrack, { props: { segments: segmentsFromCounts({ read: 1, reading: 1, unread: 1 }), label: '1 of 3 read' } })

    expect(wrapper.get('[role="img"]').attributes('aria-label')).toBe('1 of 3 read')
    expect(wrapper.findAll('.volume-seg').map((bar) => bar.attributes('data-status'))).toEqual(['read', 'reading', 'unread'])
  })

  it('tells its style how many bars have to share the width', () => {
    const wrapper = mount(StatusTrack, { props: { segments: segmentsFromCounts({ read: 60, reading: 0, unread: 0 }), label: 'all read' } })

    expect(wrapper.attributes('style')).toContain('--volume-seg-count: 60')
    expect(wrapper.classes()).toContain('min-w-0')
  })

  it('draws nothing without segments', () => {
    const wrapper = mount(StatusTrack, { props: { segments: [], label: 'nothing' } })

    expect(wrapper.find('[role="img"]').exists()).toBe(false)
  })
})
