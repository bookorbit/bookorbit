import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { FileRenameResult } from '@bookorbit/types'

import WriteAndRenameResultPanel from '../WriteAndRenameResultPanel.vue'

function mountPanel(rename: FileRenameResult) {
  return mount(WriteAndRenameResultPanel, {
    props: {
      result: {
        write: { status: 'success', fieldsWritten: ['title'], durationMs: 1 },
        rename,
        libraryAutoWriteEnabled: true,
        libraryAutoRenameEnabled: true,
      },
    },
  })
}

describe('WriteAndRenameResultPanel', () => {
  it('says why the files kept their names when another copy uses the folder', () => {
    const wrapper = mountPanel({ status: 'skipped', code: 'target_folder_has_copy', reason: 'server wording', durationMs: 1 })

    expect(wrapper.text()).toContain('Files not renamed: another copy of this book uses that folder.')
    expect(wrapper.text()).not.toContain('server wording')
  })

  it("shows the server's reason for any other skip", () => {
    const wrapper = mountPanel({ status: 'skipped', reason: 'path unchanged', durationMs: 1 })

    expect(wrapper.text()).toContain('path unchanged')
  })
})
