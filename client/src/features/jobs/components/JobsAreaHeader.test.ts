import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({ permissions: new Set<string>(), demo: { value: false } }))

vi.mock('vue-router', () => ({ useRoute: () => ({ name: 'jobs-imported-guides' }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => account.permissions.has(name), isDemoRestrictedAccount: account.demo }),
}))

import JobsAreaHeader from './JobsAreaHeader.vue'

function tabs() {
  const wrapper = mount(JobsAreaHeader, {
    global: { stubs: { PageTitleRow: true, RouterLink: { props: ['to'], template: '<a :href="to.name"><slot /></a>' } } },
  })
  return wrapper.findAll('nav a').map((link) => [link.attributes('href'), link.text(), link.attributes('aria-current') ?? null])
}

describe('JobsAreaHeader', () => {
  beforeEach(() => {
    account.permissions.clear()
    account.demo.value = false
  })

  it('shows the imported guides to those who may build one, without the list of all guides', () => {
    expect(tabs()).toEqual([['jobs-activity', 'Activity', null]])
    account.permissions.add('library_generate_story_guide')
    expect(tabs()).toEqual([
      ['jobs-activity', 'Activity', null],
      ['jobs-imported-guides', 'Imported guides', 'page'],
    ])
    account.permissions.add('manage_app_settings')
    expect(tabs().map(([, label]) => label)).toEqual(['Activity', 'Story guides', 'Imported guides'])
    account.demo.value = true
    expect(tabs().map(([, label]) => label)).toEqual(['Activity', 'Story guides'])
  })
})
