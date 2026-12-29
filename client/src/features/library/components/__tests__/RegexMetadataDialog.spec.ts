import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAGAZINES_REGEX_METADATA, readIssuePath } from '@bookorbit/types'
import { api } from '@/lib/api'

import RegexMetadataDialog from '../RegexMetadataDialog.vue'

vi.mock('@/lib/api', () => ({ api: vi.fn<typeof api>() }))

async function previewOf(path: string) {
  const issue = readIssuePath(path)
  const answers: Record<string, unknown> = {
    validate: { valid: true, diagnostics: [] },
    preview: { inputPath: path, matched: true, ruleIndex: 0, groups: {}, metadata: { title: issue.title, issue }, diagnostics: [] },
  }
  vi.mocked(api).mockImplementation(async (url) => new Response(JSON.stringify(answers[String(url).split('/').at(-1)!])))
  mount(RegexMetadataDialog, {
    props: { config: MAGAZINES_REGEX_METADATA, organizationMode: 'book_per_file' },
    attachTo: document.body,
  })
  await flushPromises()
  const input = document.querySelector<HTMLInputElement>('[placeholder^="Author/"]')!
  input.value = path
  input.dispatchEvent(new Event('input'))
  await flushPromises()
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Preview')!
  button.click()
  await flushPromises()
  return [...document.querySelectorAll('dl dd')].at(-1)?.textContent
}

describe('RegexMetadataDialog', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it.each([
    ['The New Yorker/1928/The New Yorker 1928-03-17.pdf', 'Mar 17, 1928'],
    ['Amazing Stories/Amazing Stories 1930-12 No 57.pdf', 'December 1930 · No. 57'],
    ['Wired/Wired Jul-Aug 2024.pdf', 'Jul-Aug 2024'],
    ['Wired/Specials/Wired Gift Guide 2024.pdf', 'Gift Guide 2024 · Special'],
    ['Wired/Wired 03-2024.pdf', 'No date'],
  ])('shows what a magazine rule reads from %s', async (path, issue) => {
    expect((await previewOf(path))?.replace(/\s/g, ' ')).toBe(issue)
  })
})
