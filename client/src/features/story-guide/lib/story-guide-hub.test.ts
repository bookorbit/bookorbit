import { beforeEach, describe, expect, it } from 'vitest'

import { GUIDE_HUB_ORIGIN, guideHubBookKey, guideHubStorageKey, storedGuideLink } from './story-guide-hub'

const BUILT = '2026-11-28T12:00:00.000Z'
const KEY = guideHubBookKey(7, 812, BUILT)

function remember(value: unknown, userId = 3) {
  localStorage.setItem(guideHubStorageKey(userId), typeof value === 'string' ? value : JSON.stringify(value))
}

describe('storedGuideLink', () => {
  beforeEach(() => localStorage.clear())

  it('names the guide as it was built for a file', () => {
    expect(guideHubBookKey(7, 812, BUILT)).toBe(`7/812/${BUILT}`)
    expect(guideHubBookKey(7, null, BUILT)).toBe(`7//${BUILT}`)
  })

  it('gives the link of a guide the person published, which the hub made public', () => {
    remember({ connection: { grant: 'g', login: 'bookwright' }, guides: { [KEY]: { id: 'abcde12345', state: 'public' } } })
    expect(storedGuideLink(3, 7, 812, BUILT)).toBe(`${GUIDE_HUB_ORIGIN}/guides/abcde12345`)
  })

  it('has none for a guide under review, for another build of the book, or for another person', () => {
    remember({ connection: { grant: 'g', login: 'bookwright' }, guides: { [KEY]: { id: 'abcde12345', state: 'held' } } })
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
    remember({ connection: { grant: 'g', login: 'bookwright' }, guides: { [KEY]: { id: 'abcde12345', state: 'public' } } })
    expect(storedGuideLink(3, 7, 812, '2026-12-01T12:00:00.000Z')).toBeNull()
    expect(storedGuideLink(4, 7, 812, BUILT)).toBeNull()
  })

  it('has none once the connection is forgotten, as the publish dialog also forgets the publication', () => {
    remember({ connection: null, guides: { [KEY]: { id: 'abcde12345', state: 'public' } } })
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
  })

  it("does not trust an id that is not the hub's shape, and survives storage that is empty or damaged", () => {
    remember({ connection: { grant: 'g', login: 'x' }, guides: { [KEY]: { id: '../evil', state: 'public' } } })
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
    remember('{not json')
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
    remember('null')
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
    localStorage.clear()
    expect(storedGuideLink(3, 7, 812, BUILT)).toBeNull()
  })
})
