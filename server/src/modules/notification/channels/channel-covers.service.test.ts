import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import sharp from 'sharp';

import { bookCoverSlotThumbnailPath } from '../../../common/book-cover-storage';
import { safeFetchFollowingRedirects } from '../../../common/utils/safe-fetch';
import { ChannelCovers } from './channel-covers.service';
import { respond, startReceiver } from './testing/receiver';

vi.mock('../../../common/utils/safe-fetch', async (original) => {
  const actual = await original<typeof import('../../../common/utils/safe-fetch')>();
  return { ...actual, safeFetchFollowingRedirects: vi.fn(actual.safeFetchFollowingRedirects) };
});

const fetched = vi.mocked(safeFetchFollowingRedirects);
const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 4, background: '#336699ff' } })
    .png()
    .toBuffer();
const respondWith = (body: BodyInit, status = 200) => fetched.mockResolvedValueOnce(new Response(body, { status }));

let appDataPath: string;
let covers: ChannelCovers;

beforeEach(async () => {
  appDataPath = await mkdtemp(join(tmpdir(), 'channel-covers-'));
  covers = new ChannelCovers({ appDataPath } as never);
});
afterEach(async () => {
  await rm(appDataPath, { recursive: true, force: true });
  fetched.mockClear();
});

describe('ChannelCovers', () => {
  it('has nothing for a message without a book', async () => {
    await expect(covers.find(undefined)).resolves.toBeNull();
    await expect(covers.find({ bookId: 5 })).resolves.toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each(['ebook', 'audio'] as const)('uses the small cover of the %s medium', async (medium) => {
    const path = bookCoverSlotThumbnailPath(appDataPath, 5, medium);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, 'thumbnail');

    await expect(covers.find({ bookId: 5, url: 'https://covers.example.com/a.jpg' })).resolves.toEqual({
      bytes: Buffer.from('thumbnail'),
      contentType: 'image/jpeg',
      fileName: 'cover.jpg',
    });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('makes a small JPEG of the address a request came with', async () => {
    respondWith(new Uint8Array(await image(1600, 2400)));
    const picture = await covers.find({ url: 'https://covers.example.com/a.png' });

    expect(await sharp(picture?.bytes).metadata()).toMatchObject({ format: 'jpeg', width: 400, height: 600 });
  });

  it.each([
    ['no picture', () => respondWith('<html>')],
    ['an error', () => respondWith('gone', 404)],
    ['far too much', () => respondWith(new Uint8Array(6 * 1024 * 1024))],
    ['nothing', () => fetched.mockRejectedValueOnce(new Error('unreachable'))],
  ])('goes without when the address has %s', async (_, prepare) => {
    prepare();
    await expect(covers.find({ url: 'https://covers.example.com/a.png' })).resolves.toBeNull();
  });

  it('never asks this machine or the home network for a picture', async () => {
    const receiver = await startReceiver(respond(200, await image(10, 10)));
    await expect(covers.find({ url: `${receiver.url}/a.png` })).resolves.toBeNull();
    await receiver.close();
    expect(receiver.requests).toHaveLength(0);
  });
});
