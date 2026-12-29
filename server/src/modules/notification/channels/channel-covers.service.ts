import { readFile, stat } from 'fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import sharp from 'sharp';
import { COVER_MEDIA, type ChannelCoverSource } from '@bookorbit/types';

import { bookCoverSlotThumbnailPath } from '../../../common/book-cover-storage';
import { readBoundedBytes } from '../../../common/utils/bounded-response';
import { safeFetchFollowingRedirects } from '../../../common/utils/safe-fetch';
import { withDeadline } from '../../../common/utils/with-deadline.utils';
import { storageConfig } from '../../../config/config';

const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
const MAX_INPUT_PIXELS = 50_000_000;
const MAX_REDIRECTS = 3;
const PICTURE_WIDTH = 400;
const PICTURE_HEIGHT = 600;
export const COVER_TIMEOUT_MS = 10_000;

export interface ChannelPicture {
  bytes: Buffer;
  contentType: 'image/jpeg';
  fileName: string;
}

/** A small picture for a message, or none. A message never waits long for one, and never fails over it. */
@Injectable()
export class ChannelCovers {
  constructor(@Inject(storageConfig.KEY) private readonly storage: ConfigType<typeof storageConfig>) {}

  async find(source: ChannelCoverSource | undefined): Promise<ChannelPicture | null> {
    if (!source) return null;
    const deadline = AbortSignal.timeout(COVER_TIMEOUT_MS);
    try {
      const bytes = await withDeadline(this.load(source, deadline), deadline);
      return bytes && { bytes, contentType: 'image/jpeg', fileName: 'cover.jpg' };
    } catch {
      return null;
    }
  }

  private async load({ bookId, url }: ChannelCoverSource, signal: AbortSignal): Promise<Buffer | null> {
    const stored = bookId === undefined ? null : await this.storedThumbnail(bookId);
    if (stored) return stored;
    return url === undefined ? null : this.remotePicture(url, signal);
  }

  private async storedThumbnail(bookId: number): Promise<Buffer | null> {
    for (const medium of COVER_MEDIA) {
      const path = bookCoverSlotThumbnailPath(this.storage.appDataPath, bookId, medium);
      try {
        if ((await stat(path)).size > MAX_PICTURE_BYTES) continue;
        return await readFile(path);
      } catch {
        // No cover for this medium.
      }
    }
    return null;
  }

  /** The address came with a request, from a reader or a metadata provider, so only public ones are asked. */
  private async remotePicture(url: string, signal: AbortSignal): Promise<Buffer | null> {
    const response = await safeFetchFollowingRedirects(url, { signal }, { maxRedirects: MAX_REDIRECTS });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const bytes = await readBoundedBytes(response, MAX_PICTURE_BYTES);
    return sharp(bytes, { failOn: 'error', limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize(PICTURE_WIDTH, PICTURE_HEIGHT, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 82 })
      .toBuffer();
  }
}
