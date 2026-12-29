import { NotificationType, channelMessage, type ChannelFacts, type ChannelMessageEvent } from '@bookorbit/types';

import { serverMessages } from '../../../../common/i18n/server-messages';
import type { OutgoingMessage } from '../channel-adapter';

export function outgoing(overrides: Partial<OutgoingMessage> & { event?: ChannelMessageEvent; facts?: ChannelFacts[] } = {}): OutgoingMessage {
  const event = overrides.event ?? NotificationType.BookRequestFailed;
  const facts = overrides.facts ?? [
    {
      request: { id: 214, status: 'failed', formats: ['ebook'] },
      book: { title: 'Dune', author: 'Frank Herbert' },
      requestedBy: 'Reader',
      reason: 'timeout',
    },
  ];
  return {
    id: '11111111-1111-4111-8111-111111111111',
    event,
    facts,
    message: channelMessage({ event, facts, count: 1, hideDetails: false }, serverMessages('en')),
    locale: 'en',
    link: 'https://books.example.com/requests/214?tab=all',
    createdAt: new Date('2026-12-27T12:00:00.123Z'),
    picture: null,
    recipient: null,
    ...overrides,
  };
}
