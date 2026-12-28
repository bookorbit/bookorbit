import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FollowAlongReturn from './FollowAlongReturn.vue'

describe('FollowAlongReturn', () => {
  it('is a button that says where it leads', async () => {
    const wrapper = mount(FollowAlongReturn)
    const button = wrapper.get('button')
    expect(button.text()).toBe('Back to the voice')
    await button.trigger('click')
    expect(wrapper.emitted('return')).toHaveLength(1)
  })
})
