import { NotificationType, type ChannelFacts } from '@bookorbit/types';

import { ChannelOutgoing, linkBaseOf, type MessageContent } from './channel-outgoing.service';

const facts: ChannelFacts = {
  request: { id: 214, status: 'pending', formats: ['ebook'] },
  book: { title: 'Dune', author: 'Frank Herbert' },
  requestedBy: 'Reader',
  cover: { url: 'https://covers.example.com/dune.jpg' },
  path: '/requests/214?tab=all',
};
const content = (overrides: Partial<MessageContent> = {}): MessageContent => ({
  id: 'message-1',
  event: NotificationType.BookRequestSubmitted,
  facts: [facts],
  count: 1,
  createdAt: new Date('2026-12-27T12:00:00Z'),
  recipient: null,
  ...overrides,
});
const picture = { bytes: Buffer.from('x'), contentType: 'image/jpeg', fileName: 'cover.jpg' };

function make(appUrl = 'https://books.example.com') {
  const covers = { find: vi.fn().mockResolvedValue(picture) };
  return { outgoing: new ChannelOutgoing({ appUrl } as never, covers as never), covers };
}

describe('ChannelOutgoing', () => {
  it('words a message, links it and brings its picture', async () => {
    const { outgoing, covers } = make();
    const message = await outgoing.compose(content(), { locale: null, hideDetails: false, withPicture: true });

    expect(JSON.stringify(message.message)).toContain('Dune');
    expect(message).toMatchObject({ link: 'https://books.example.com/requests/214?tab=all', picture });
    expect(covers.find).toHaveBeenCalledExactlyOnceWith(facts.cover);
  });

  it('speaks the language of the channel', async () => {
    const { outgoing } = make();
    const style = { hideDetails: false, withPicture: false };
    const english = await outgoing.compose(content(), { ...style, locale: 'en' });
    const german = await outgoing.compose(content(), { ...style, locale: 'de' });
    expect(german.message.linkLabel).toBeTruthy();
    expect(english.event).toBe(german.event);
  });

  it('hides the details of a message that was stored before the setting was switched on', async () => {
    const { outgoing, covers } = make();
    const message = await outgoing.compose(content(), { locale: 'en', hideDetails: true, withPicture: true });

    expect(JSON.stringify({ ...message, picture: null })).not.toMatch(/Dune|Herbert|Reader|covers\.example/);
    expect(covers.find).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(message.link).toBe('https://books.example.com/requests/214?tab=all');
  });

  it('does not load a picture nobody asked for', async () => {
    const { outgoing, covers } = make();
    await expect(outgoing.compose(content(), { locale: 'en', hideDetails: false, withPicture: false })).resolves.toMatchObject({ picture: null });
    expect(covers.find).not.toHaveBeenCalled();
  });

  it('leaves the link out when it would only work on the server itself', async () => {
    const { outgoing } = make('http://localhost:5173');
    await expect(outgoing.compose(content(), { locale: 'en', hideDetails: false, withPicture: false })).resolves.toMatchObject({ link: null });
  });
});

describe('linkBaseOf', () => {
  it.each([
    ['https://books.example.com', 'https://books.example.com'],
    ['https://example.com/books/', 'https://example.com/books'],
    ['http://192.168.1.5:3000', 'http://192.168.1.5:3000'],
    ['http://localhost:3000', null],
    ['http://books.localhost', null],
    ['http://127.0.0.1:3000', null],
    ['http://127.8.8.8', null],
    ['http://[::1]:3000', null],
    ['http://0.0.0.0:3000', null],
    ['not an address', null],
  ])('reads %s', (appUrl, expected) => {
    expect(linkBaseOf(appUrl)).toBe(expected);
  });
});
