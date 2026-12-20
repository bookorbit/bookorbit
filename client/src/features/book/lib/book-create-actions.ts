import { isAudioFormat, isContentBookFile, isStoryGuideTextFormat, READ_ALOUD_MAX_AUDIO_FILES, type BookFileRef } from '@bookorbit/types'

/**
 * A file a story guide could read. Menus only use what a card already carries: whether the book
 * can really be built is asked of the server when someone picks the item.
 */
export function hasStoryGuideText(files: readonly BookFileRef[]): boolean {
  return files.some((file) => isContentBookFile(file) && isStoryGuideTextFormat(file.format))
}

/** An EPUB without narration and an audiobook in the same book: the pair a read-aloud aligns. */
export function hasReadAloudSources(files: readonly BookFileRef[]): boolean {
  const content = files.filter((file) => isContentBookFile(file))
  const tracks = content.filter((file) => file.format != null && isAudioFormat(file.format)).length
  if (tracks === 0 || tracks > READ_ALOUD_MAX_AUDIO_FILES) return false
  return content.some((file) => file.format?.toLowerCase() === 'epub' && file.mediaOverlay?.available !== true)
}
