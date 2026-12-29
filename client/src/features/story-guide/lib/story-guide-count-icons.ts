import { BookA, Link, MapPin, ScrollText, Users, type LucideIcon } from '@lucide/vue'

import type { StoryGuideCountKind } from './story-guide-counts'

/** The icon of each kind of count, the same on the card and in the key to it. */
export const STORY_GUIDE_COUNT_ICONS: Record<StoryGuideCountKind, LucideIcon> = {
  people: Users,
  places: MapPin,
  terms: BookA,
  ties: Link,
  summaries: ScrollText,
}
