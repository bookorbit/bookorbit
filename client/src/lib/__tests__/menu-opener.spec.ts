import { afterEach, describe, expect, it } from 'vitest'

import { menuOpenerOf } from '../menu-opener'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('menuOpenerOf', () => {
  it('finds the control that opened the menu an item sits in', () => {
    document.body.innerHTML = `
      <button id="trigger">More</button>
      <div role="menu" aria-labelledby="trigger"><div id="item" role="menuitem">Story guide</div></div>`

    expect(menuOpenerOf(document.getElementById('item'))).toBe(document.getElementById('trigger'))
  })

  it('climbs out of submenus to the control that opened the whole menu', () => {
    document.body.innerHTML = `
      <button id="trigger">More</button>
      <div role="menu" aria-labelledby="trigger"><div id="sub-trigger" role="menuitem">Create</div></div>
      <div role="menu" aria-labelledby="sub-trigger"><div id="item" role="menuitem">Story guide</div></div>`

    expect(menuOpenerOf(document.getElementById('item'))).toBe(document.getElementById('trigger'))
  })

  it('answers null outside a menu, or for a menu that names no opener', () => {
    document.body.innerHTML = `
      <div id="loose">Story guide</div>
      <div role="menu"><div id="item" role="menuitem">Story guide</div></div>`

    expect(menuOpenerOf(document.getElementById('loose'))).toBeNull()
    expect(menuOpenerOf(document.getElementById('item'))).toBeNull()
    expect(menuOpenerOf(null)).toBeNull()
  })
})
