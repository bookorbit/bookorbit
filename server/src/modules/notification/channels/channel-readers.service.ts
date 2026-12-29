import { Injectable } from '@nestjs/common';
import {
  ChannelOnlyEvent,
  Permission,
  channelOfferOf,
  isChannelRequestEvent,
  mayBeOffered,
  type ChannelEvent,
  type ChannelFacts,
} from '@bookorbit/types';

import type { DeliveryAudience, NotificationDeliveryRow } from '../../../db/schema';
import { ChannelReaderRepository, type ChannelReader } from './channel-reader.repository';

/** A message as its reader may have it at this moment. */
export interface AllowedMessage {
  reader: ChannelReader;
  facts: ChannelFacts[];
  count: number;
}

/**
 * Who may hear of an event through a channel of their own. Asked when it is added to the queues,
 * and again when it is sent, since a message can wait for a day and much can be taken away meanwhile.
 */
@Injectable()
export class ChannelReaders {
  constructor(private readonly repository: ChannelReaderRepository) {}

  /** One query, however many readers there are. */
  async whoMayHear(userIds: readonly number[], event: ChannelEvent, audience: DeliveryAudience | null): Promise<Map<number, ChannelReader>> {
    const readers = await this.repository.findActive(userIds, libraryOf(audience));
    return new Map(readers.filter((reader) => mayHear(reader, event, audience)).map((reader) => [reader.id, reader]));
  }

  /** What is left of a message that waited, or null when nothing of it is for this reader any more. */
  async recheck(
    userId: number,
    { event, facts, count, audience }: Pick<NotificationDeliveryRow, 'event' | 'facts' | 'count' | 'audience'>,
  ): Promise<AllowedMessage | null> {
    const reader = (await this.whoMayHear([userId], event, audience)).get(userId);
    if (!reader) return null;
    // With an audience, that is what decides who hears of the library.
    const libraryIds = audience === null ? [...new Set(facts.flatMap(libraryIdsOf))] : [];
    const [openBooks, openLibraries] = await Promise.all([
      this.repository.findOpenBooks(reader, [...new Set(facts.flatMap((item) => [...bookIdsOf(item), ...listedBookIdsOf(item)]))]),
      this.repository.findOpenLibraries(reader, libraryIds),
    ]);
    const closed = libraryIds.filter((id) => !openLibraries.has(id));
    const left = facts
      .flatMap((item) => withoutClosedBooks(event, item, openBooks))
      .map((item) => personalFacts(reader, event, withoutClosedTitles(withoutClosedLibraries(item, closed), openBooks)));
    const leftCount = count - (facts.length - left.length);
    if (leftCount === 0) return null;
    // Of a long message only the first five are known. The rest is still a number.
    return { reader, facts: left.length > 0 ? left : [{}], count: leftCount };
  }

  /** For words and rules about one reader, whatever they may hear of. Undefined without a working account. */
  async find(userId: number): Promise<ChannelReader | undefined> {
    return (await this.repository.findActive([userId]))[0];
  }
}

export const readerHolds = (reader: Pick<ChannelReader, 'isSuperuser' | 'permissions'>, permission: Permission): boolean =>
  reader.isSuperuser || reader.permissions.includes(permission);

export function personalFacts(reader: ChannelReader, event: ChannelEvent, facts: ChannelFacts): ChannelFacts {
  const rest = { ...facts };
  // Readers hear of requests that are theirs, so only somebody who manages all of them is told whose one is. The bell does the same.
  if (!readerHolds(reader, Permission.ManageBookRequests)) delete rest.requestedBy;
  // Neither how many nor which: some of them may be hidden from this reader.
  if (event === ChannelOnlyEvent.BooksAdded && reader.restricted) {
    delete rest.count;
    delete rest.books;
  }
  return rest;
}

const libraryOf = (audience: DeliveryAudience | null) => (audience && 'libraryId' in audience ? audience.libraryId : undefined);

export function mayHear(reader: ChannelReader, event: ChannelEvent, audience: DeliveryAudience | null): boolean {
  const offer = channelOfferOf(event);
  return (
    offer !== null &&
    mayBeOffered(offer, reader) &&
    readerHolds(reader, Permission.NotificationAccess) &&
    !reader.permissions.includes(Permission.DemoRestricted) &&
    (audience === null || !('permission' in audience) || readerHolds(reader, audience.permission)) &&
    (event !== ChannelOnlyEvent.BooksAdded || !reader.hiddenLibraryIds.includes(libraryOf(audience) ?? 0))
  );
}

function libraryIdsOf({ library, path }: ChannelFacts): number[] {
  const linked = /^\/library\/(\d+)/.exec(path ?? '')?.[1];
  return [library?.id, linked && Number(linked)].filter((id): id is number => typeof id === 'number');
}

/** What was done stays the reader's to know, but not the name of a library they cannot open any more. */
function withoutClosedLibraries(facts: ChannelFacts, closed: readonly number[]): ChannelFacts {
  if (!libraryIdsOf(facts).some((id) => closed.includes(id))) return facts;
  const rest: ChannelFacts = { ...facts, path: '/' };
  delete rest.library;
  return rest;
}

function bookIdsOf({ book, bookId, cover, path }: ChannelFacts): number[] {
  const linked = /^\/book\/(\d+)/.exec(path ?? '')?.[1];
  return [book?.id, bookId, cover?.bookId, linked && Number(linked)].filter((id): id is number => typeof id === 'number');
}

const listedBookIdsOf = ({ books = [] }: ChannelFacts): number[] => books.flatMap(({ id }) => id ?? []);

/** Of several books only the names go. How many there were stays true. */
function withoutClosedTitles(facts: ChannelFacts, open: ReadonlySet<number>): ChannelFacts {
  return facts.books ? { ...facts, books: facts.books.filter(({ id }) => id === undefined || open.has(id)) } : facts;
}

/** Somebody's request stays theirs when they cannot open the book: only the link and its picture go. Anything else about a closed book goes whole. */
function withoutClosedBooks(event: ChannelEvent, facts: ChannelFacts, open: ReadonlySet<number>): ChannelFacts[] {
  if (bookIdsOf(facts).every((id) => open.has(id))) return [facts];
  if (!isChannelRequestEvent(event)) return [];
  const { cover, ...rest } = facts;
  const isOpen = (id: number | undefined) => id === undefined || open.has(id);
  const [linked] = bookIdsOf({ path: facts.path });
  return [
    {
      ...rest,
      ...(isOpen(linked) ? {} : { path: '/requests' }),
      ...(isOpen(cover?.bookId) ? (cover ? { cover } : {}) : cover?.url ? { cover: { url: cover.url } } : {}),
    },
  ];
}
