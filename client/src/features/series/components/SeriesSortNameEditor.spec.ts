import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type { SeriesDetail } from '@bookorbit/types'
import { i18n } from '@/i18n'
import SeriesSortNameEditor from './SeriesSortNameEditor.vue'

vi.mock('../api/series', () => ({
  updateSeriesSortName: vi.fn<typeof import('../api/series').updateSeriesSortName>(),
}))

function makeInfo(id: number, name: string, sortName: string): SeriesDetail {
  return {
    id,
    name,
    sortName,
    sortNameSource: 'auto',
    sortNameLanguage: 'en',
    canEditSortName: true,
    bookCount: 2,
    readCount: 0,
    authors: [],
    possibleGaps: [],
    expectedBookCount: null,
  }
}

describe('SeriesSortNameEditor', () => {
  it('closes edit mode and resets the draft when the series changes in place', async () => {
    const wrapper = mount(SeriesSortNameEditor, {
      props: { info: makeInfo(1, 'The Expanse', 'Expanse, The') },
      global: { plugins: [i18n] },
    })

    await wrapper.find('button').trigger('click')
    expect(wrapper.find('form').exists()).toBe(true)
    await wrapper.find('input').setValue('Custom Draft')

    await wrapper.setProps({ info: makeInfo(2, 'The Witcher', 'Witcher, The') })

    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.text()).toContain('Witcher, The')

    await wrapper.find('button').trigger('click')
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('Witcher, The')
  })
})
