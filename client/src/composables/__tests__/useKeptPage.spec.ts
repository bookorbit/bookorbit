import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, type Ref } from 'vue'
import { createRouter, createWebHistory, RouterView, type Router } from 'vue-router'
import { useKeptPage } from '../useKeptPage'

let visit: Ref<number>
let router: Router
let wrapper: VueWrapper
let shell: HTMLElement
const Kept = defineComponent({
  name: 'KeptView',
  setup() {
    visit = useKeptPage().visit
    return () => h('div')
  },
})

async function back() {
  router.back()
  await new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))
  await flushPromises()
}

beforeEach(async () => {
  shell = document.createElement('div')
  shell.className = 'app-shell-scroll'
  shell.scrollTo = ((options: ScrollToOptions) => {
    shell.scrollTop = options.top ?? 0
  }) as typeof shell.scrollTo
  document.body.append(shell)
  router = createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/kept', name: 'kept', component: Kept },
      { path: '/other', name: 'other', component: { render: () => null } },
    ],
  })
  await router.push('/kept')
  wrapper = mount(
    defineComponent({
      setup: () => () =>
        h(RouterView, null, {
          default: ({ Component }: { Component: ReturnType<typeof h> }) => h(KeepAlive, { include: ['KeptView'] }, [Component]),
        }),
    }),
    { global: { plugins: [router] }, attachTo: shell },
  )
  await flushPromises()
})
afterEach(() => {
  wrapper.unmount()
  shell.remove()
})

describe('useKeptPage', () => {
  it('goes back to the same spot without starting over', async () => {
    shell.scrollTop = 1099
    await router.push('/other')
    await flushPromises()
    shell.scrollTop = 0
    await back()
    expect([shell.scrollTop, visit.value]).toEqual([1099, 0])
  })

  it('counts opening it again as a new visit, from the top', async () => {
    shell.scrollTop = 1099
    await router.push('/other')
    await flushPromises()
    shell.scrollTop = 0
    await router.push('/kept')
    await flushPromises()
    expect([shell.scrollTop, visit.value]).toEqual([0, 1])
  })

  it('remembers the address it was last left at', async () => {
    await router.push('/kept?from=books:1')
    await flushPromises()
    shell.scrollTop = 300
    await router.push('/other')
    await flushPromises()
    shell.scrollTop = 0
    await back()
    expect([router.currentRoute.value.fullPath, shell.scrollTop, visit.value]).toEqual(['/kept?from=books:1', 300, 0])
  })
})
