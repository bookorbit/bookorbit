import { SCROLLER_TYPE } from '@bookorbit/types';
import type { ScrollerType as SharedScrollerType } from '@bookorbit/types';

export const ScrollerType = SCROLLER_TYPE;
export type ScrollerType = SharedScrollerType;
/** Shelves the dashboard selects itself. The others show a list that has its own access path. */
export type LibraryScrollerType = Exclude<ScrollerType, 'smart-scope' | 'collection'>;
