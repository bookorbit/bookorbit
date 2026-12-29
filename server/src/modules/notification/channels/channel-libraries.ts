import { ConflictException } from '@nestjs/common';
import { ChannelOnlyEvent, currentChannelEvents, presetWithinLibraries, type ChannelEvents } from '@bookorbit/types';

import type { NotificationDeliveryRow } from '../../../db/schema';
import { refused } from './channel-request-errors';

/** The libraries of whoever sets up a shared channel or reads its log. Null for a superuser, who has all of them. */
export type VisibleLibraries = ReadonlySet<number> | null;

type NewBooks = ChannelEvents['newBooks'];

export const libraryNotVisible = () => refused(ConflictException, 'LIBRARY_NOT_VISIBLE', 'This is about a library you cannot see');

const chosenLibraries = (events: ChannelEvents): NewBooks => currentChannelEvents(events, 'shared').newBooks;

function goesFurther(newBooks: NewBooks, visible: VisibleLibraries): boolean {
  if (visible === null || newBooks === 'off') return false;
  return newBooks === 'all' || newBooks.some((id) => !visible.has(id));
}

/** A new channel: a preset stands for the libraries its maker sees, and others cannot be named by hand. */
export function newChannelEvents(events: ChannelEvents, visible: VisibleLibraries): ChannelEvents {
  if (visible === null || !goesFurther(chosenLibraries(events), visible)) return events;
  if (events.preset === 'custom') throw libraryNotVisible();
  return presetWithinLibraries(events.preset, [...visible]);
}

/** A choice that goes further than what somebody sees can stay or become smaller, and nothing else. */
export function assertMayChoose(before: ChannelEvents, after: ChannelEvents, visible: VisibleLibraries): void {
  const [had, wanted] = [chosenLibraries(before), chosenLibraries(after)];
  if (!goesFurther(wanted, visible) || wanted === had) return;
  if (Array.isArray(had) && Array.isArray(wanted) && wanted.every((id) => had.includes(id))) return;
  throw libraryNotVisible();
}

/** Those a channel hears of new books in although whoever asks cannot see them. */
export function hiddenChoice(events: ChannelEvents, visible: VisibleLibraries): 'all' | number[] {
  const newBooks = chosenLibraries(events);
  if (visible === null || newBooks === 'off') return [];
  return newBooks === 'all' ? newBooks : newBooks.filter((id) => !visible.has(id));
}

/** New books in a library that whoever asks cannot see. */
export function isOutOfSight({ event, facts }: Pick<NotificationDeliveryRow, 'event' | 'facts'>, visible: VisibleLibraries): boolean {
  if (visible === null || event !== ChannelOnlyEvent.BooksAdded) return false;
  return !facts.every(({ library }) => library && visible.has(library.id));
}
