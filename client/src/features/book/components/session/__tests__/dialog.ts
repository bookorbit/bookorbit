import { DOMWrapper } from '@vue/test-utils'
import type { SessionBook } from '../../../lib/session-book'

export function sessionBook(id: number, title: string | null, overrides: Partial<SessionBook> = {}): SessionBook {
  return { id, title, authors: [], hasCover: false, coverVersion: null, pageCount: null, formats: null, ...overrides }
}

/** What a screen reader says for a control: its own label, the element that labels it, its `<label>`, or its text. */
function nameOf(control: Element): string {
  const label = control.getAttribute('aria-label')
  if (label) return label
  const by = document.getElementById(control.getAttribute('aria-labelledby') ?? '')
  const labels = (control as HTMLInputElement).labels
  const copy = (by ?? labels?.[0] ?? control).cloneNode(true) as Element
  for (const other of copy.querySelectorAll('input, select, [aria-hidden="true"]')) other.remove()
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The session dialogs are drawn at the end of the page, outside the component that opens them. */
function element(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"]')
}

export function dialogOpen(): boolean {
  return element() !== null
}

function dialog(): HTMLElement {
  const found = element()
  if (!found) throw new Error('No dialog is open')
  return found
}

export function dialogTitle(): string {
  return nameOf(dialog())
}

export function dialogText(): string {
  return (dialog().textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** The problem the dialog names, if any. */
export function dialogError(): string | null {
  return dialog().querySelector('[role="alert"]')?.textContent?.trim() ?? null
}

function controls<T extends Element>(selector: string, name: string | RegExp): T[] {
  return [...dialog().querySelectorAll<T>(selector)].filter((control) => {
    const spoken = nameOf(control)
    return typeof name === 'string' ? spoken === name : name.test(spoken)
  })
}

export function hasField(name: string): boolean {
  return controls('input, select', name).length > 0
}

export function field(name: string): DOMWrapper<HTMLInputElement> {
  const [found] = controls<HTMLInputElement>('input, select', name)
  if (!found) throw new Error(`No field named ${name}. There are: ${[...dialog().querySelectorAll('input, select')].map(nameOf).join(', ')}`)
  return new DOMWrapper(found)
}

export function hasDialogButton(name: string | RegExp): boolean {
  return controls('button', name).length > 0
}

export function dialogButton(name: string | RegExp): DOMWrapper<HTMLButtonElement> {
  const [found] = controls<HTMLButtonElement>('button', name)
  if (!found) throw new Error(`No button named ${name}. There are: ${[...dialog().querySelectorAll('button')].map(nameOf).join(', ')}`)
  return new DOMWrapper(found)
}

/** The line that describes a field, such as the note under the progress. */
export function noteOf(name: string): string {
  return document.getElementById(field(name).attributes('aria-describedby') ?? '')?.textContent?.trim() ?? ''
}

/** What the "Ends" line shows. */
export function endsAt(): string {
  return controls('output', 'Ends')[0]?.textContent?.trim() ?? ''
}

/** Pressing the dialog's own button, or Enter in one of its fields. */
export async function submitDialog(): Promise<void> {
  await new DOMWrapper(dialog().querySelector('form')!).trigger('submit')
}

export async function pressEscape(): Promise<void> {
  await new DOMWrapper(dialog()).trigger('keydown', { key: 'Escape' })
}
