import { describe, expect, it } from 'vitest'

import { HOME_NTFY } from '../testing/channel-fixtures'
import { choiceKey, personalChoices, sharedChoices } from './channel-choices'

const keys = (groups: ReturnType<typeof personalChoices>) => groups.map(({ id, choices }) => [id, ...choices.map(choiceKey)])

describe('what a channel can start with', () => {
  it('is what an admin shared, then what needs an account', () => {
    const second = { ...HOME_NTFY, channelId: 7, name: 'Other ntfy' }

    expect(keys(personalChoices(['ntfy', 'webhook'], [HOME_NTFY, second]))).toEqual([
      ['sharedByServer', 'ntfy-1', 'ntfy-7'],
      ['ownAccount', 'ntfy', 'webhook'],
    ])
  })

  it('leaves out a group with nothing in it', () => {
    expect(keys(personalChoices(['webhook'], []))).toEqual([['ownAccount', 'webhook']])
    expect(keys(sharedChoices(['webhook']))).toEqual([['everythingElse', 'webhook']])
    expect(personalChoices([], [])).toEqual([])
  })

  it('leaves out a shared channel this page has no form for', () => {
    expect(
      keys(
        personalChoices(
          ['webhook'],
          [
            { ...HOME_NTFY, service: 'webhook' },
            { ...HOME_NTFY, service: 'web_push' },
          ],
        ),
      ),
    ).toEqual([['ownAccount', 'webhook']])
  })
})
