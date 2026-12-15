import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { SmartScope } from '@bookorbit/types'

import ArrangeDock from '../ArrangeDock.vue'

const PROPS = { cards: [], shelves: [], smartScopes: [], isFull: false, saving: false, failed: false } as const
const show = (props: Partial<InstanceType<typeof ArrangeDock>['$props']> = {}) => mount(ArrangeDock, { props: { ...PROPS, ...props } })
const button = (wrapper: ReturnType<typeof show>, name: string) =>
  wrapper.findAll('button').find((entry) => (entry.attributes('aria-label') ?? entry.text()) === name)!

describe('ArrangeDock', () => {
  it('offers each card and shelf with what it shows', async () => {
    const wrapper = show({ cards: ['your-week'], shelves: ['want-to-read'] })

    expect(button(wrapper, 'Add Your Week').text()).toContain('What you read each day')
    await button(wrapper, 'Add Your Week').trigger('click')
    await button(wrapper, 'Add Want to Read').trigger('click')

    expect(wrapper.emitted('add')).toEqual([[{ kind: 'card', type: 'your-week' }], [{ kind: 'shelf', type: 'want-to-read' }]])
  })

  it('takes no more shelves when the page is full, but still cards', () => {
    const wrapper = show({ cards: ['your-week'], shelves: ['want-to-read'], smartScopes: [{ id: 1, name: 'Unread' } as SmartScope], isFull: true })

    expect(button(wrapper, 'Add Your Week').attributes('disabled')).toBeUndefined()
    expect(button(wrapper, 'Add Want to Read').attributes('disabled')).toBeDefined()
    expect(button(wrapper, 'Add Want to Read').attributes('title')).toContain('Remove a shelf')
  })

  it('says so when everything is on the page', () => {
    expect(show().text()).toContain('Everything is on your dashboard.')
    expect(show({ cards: ['your-week'] }).text()).not.toContain('Everything is on your dashboard.')
  })

  it('reports a failed save and cannot be pressed twice while saving', () => {
    expect(show({ failed: true }).get('[role="alert"]').text()).toContain('Could not save')
    const saving = show({ saving: true })
    expect(button(saving, 'Done').attributes('disabled')).toBeDefined()
    expect(button(saving, 'Cancel').attributes('disabled')).toBeDefined()
  })
})
