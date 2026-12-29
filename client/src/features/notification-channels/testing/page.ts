import { flushPromises } from '@vue/test-utils'

// The sheet is drawn outside the page, so everything is looked for in the whole document.

export function button(name: string, within: ParentNode = document.body): HTMLButtonElement {
  // Some buttons carry a second, shorter text for phones.
  const texts = (item: Element) => [item.getAttribute('aria-label'), item.textContent, ...[...item.children].map((child) => child.textContent)]
  const found = [...within.querySelectorAll('button')].find((item) => texts(item).some((text) => text?.trim() === name))
  if (!found) throw new Error(`no button "${name}"`)
  return found
}

export async function press(name: string, within?: ParentNode): Promise<void> {
  button(name, within).click()
  await flushPromises()
}

export const sheet = () => document.body.querySelector<HTMLElement>('[role="dialog"]')

export async function pick(choice: string, within: ParentNode = document.body): Promise<void> {
  within.querySelector<HTMLElement>(`[data-testid="channel-service-${choice}"]`)!.click()
  await flushPromises()
}

export async function type(id: string, value: string): Promise<void> {
  const input = document.body.querySelector<HTMLInputElement>(`#${id}`)!
  input.value = value
  input.dispatchEvent(new Event('input'))
  await flushPromises()
}

export async function pressDelete(): Promise<void> {
  const trigger = sheet()!.querySelector<HTMLElement>('footer [aria-haspopup="menu"]')!
  trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await flushPromises()
  document.body.querySelector<HTMLElement>('[role="menuitem"]')!.click()
  await flushPromises()
}
