import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({ permissions: new Set<string>() }))

vi.mock('vue-router', () => ({ useRoute: () => ({ name: 'jobs-story-guides' }) }))
vi.mock('@/features/auth/composables/usePermissions', () => ({
  usePermissions: () => ({ hasPermission: (name: string) => account.permissions.has(name) }),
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
  })

  it('shows the story guides tab to settings managers', () => {
    expect(tabs()).toEqual([['jobs-activity', 'Activity', null]])
    account.permissions.add('manage_app_settings')
    expect(tabs()).toEqual([
      ['jobs-activity', 'Activity', null],
      ['jobs-story-guides', 'Story guides', 'page'],
    ])
  })
})
