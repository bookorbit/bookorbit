/**
 * The control that opened the menu an item sits in, through any submenus. A dialog opened from a
 * menu item outlives the item, so this is where its focus goes back when it closes. Menus name the
 * control that opened them with `aria-labelledby`.
 */
export function menuOpenerOf(item: Element | null): HTMLElement | null {
  let menu = item?.closest('[role="menu"]') ?? null
  let opener: HTMLElement | null = null
  while (menu) {
    const id = menu.getAttribute('aria-labelledby')
    const trigger = id ? document.getElementById(id) : null
    if (!trigger || trigger === opener) break
    opener = trigger
    menu = trigger.closest('[role="menu"]')
  }
  return opener
}
