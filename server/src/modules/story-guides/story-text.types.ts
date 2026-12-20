import { isStoryGuideTextFormat } from '@bookorbit/types';

import type { BookFileTextRow } from '../../db/schema';

/** Shared with the web client, which offers a build only for books in one of these formats. */
export const isStoryTextFormat = isStoryGuideTextFormat;

export interface StoryTextFile {
  id: number;
  bookId: number;
  absolutePath: string;
  sizeBytes: number | null;
  mtime: Date | null;
  format: string | null;
}

/** Moves a guide from a file's old text key to its new one when the extraction rules change. */
export interface StoryTextKeyMoves {
  move(fromKey: string, toKey: string): Promise<boolean>;
}

export const STORY_TEXT_KEY_MOVES = Symbol('STORY_TEXT_KEY_MOVES');

/** Why a file's cached text cannot be built from, if it cannot. */
export type StoryTextRefusal = 'unreadable' | 'too-large' | 'language' | 'too-short' | 'too-long';

export type StoryTextRow = BookFileTextRow;
