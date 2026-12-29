import { STATISTICS_LANGUAGE_RAW_PREFIX, type LibraryStatsLanguage } from '@bookorbit/types'
import { formatLanguageName } from '@/i18n/formatters'

/**
 * What the languages card calls a language: a code's name in the reader's own language
 * (`en` reads "English", or "Englisch" in German), or a stored spelling that names no language
 * shown as it was written. A code the browser cannot name is shown as the code.
 */
export function languageDisplayName(language: Pick<LibraryStatsLanguage, 'key' | 'spelling'>): string {
  if (language.key.startsWith(STATISTICS_LANGUAGE_RAW_PREFIX))
    return language.spelling?.trim() || language.key.slice(STATISTICS_LANGUAGE_RAW_PREFIX.length)
  const name = formatLanguageName(language.key)
  return name && name !== language.key ? name : language.key.toUpperCase()
}
