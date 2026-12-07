import { afterEach, describe, expect, it } from 'vitest'
import { activateI18nLocale } from '@/i18n'
import { languageDisplayName } from './languages'

describe('languageDisplayName', () => {
  afterEach(() => {
    activateI18nLocale('en')
  })

  it('names a language code in the reader language', () => {
    activateI18nLocale('en')
    expect(languageDisplayName({ key: 'en', spelling: null })).toBe('English')
    expect(languageDisplayName({ key: 'nl', spelling: null })).toBe('Dutch')
    activateI18nLocale('de')
    expect(languageDisplayName({ key: 'en', spelling: null })).toBe('Englisch')
  })

  it('shows a stored spelling that names no language as it was written', () => {
    expect(languageDisplayName({ key: 'raw:klingon', spelling: 'Klingon' })).toBe('Klingon')
    expect(languageDisplayName({ key: 'raw:und', spelling: 'UND' })).toBe('UND')
    expect(languageDisplayName({ key: 'raw:und', spelling: null })).toBe('und')
  })

  it('shows a code the browser cannot name as the code', () => {
    expect(languageDisplayName({ key: 'qqq', spelling: null })).toBe('QQQ')
  })
})
