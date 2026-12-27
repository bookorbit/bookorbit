import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { BadRequestException, ConflictException, Injectable, NotFoundException, PreconditionFailedException } from '@nestjs/common';
import {
  AUDIOBOOK_MANIFEST_SCHEMA,
  AUDIOBOOK_MANIFEST_VERSION,
  isAudioFormat,
  type AudiobookBookmark,
  type AudiobookManifest,
  type AudiobookManifestAsset,
  type AudiobookManifestChapter,
  type AudiobookPlaybackState,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { audiobookLayout, computeAudiobookPositionsKey } from '../../common/utils/audiobook-chapters.utils';
import type { BookmarkRow } from '../../db/schema';
import { AchievementEventsService, AUDIOBOOK_PROGRESS_CHANGED_EVENT } from '../achievement/achievement-events.service';
import { AudiobookChaptersService } from '../audiobook-chapters/audiobook-chapters.service';
import { BookService } from '../book/book.service';
import type { CreateAudiobookBookmarkDto } from './dto/create-audiobook-bookmark.dto';
import type { PutAudiobookPlaybackStateDto } from './dto/put-audiobook-playback-state.dto';
import type { UpdateAudiobookBookmarkDto } from './dto/update-audiobook-bookmark.dto';
import { audiobookClientKind } from './audiobook-client-kind';
import { audiobookTotalDurationMs } from './audiobook-duration';
import { AudiobookRepository } from './audiobook.repository';

type AudioFileRow = Awaited<ReturnType<AudiobookRepository['findAudioFiles']>>[number];

// Durations are stored as whole seconds, so a real position can sit up to half a second past the
// rounded duration. Accept a little beyond it and clamp, rather than refusing the tail of a track.
const DURATION_SLACK_MS = 1_000;

// A track the scanner could not measure leaves no exact percentage. It is estimated against the
// book's total instead, as the player's scrubber is, and kept short of the end: that track is
// missing from the total, so an estimate can reach 100% long before the listener does.
const ESTIMATED_PERCENTAGE_CEILING = 99;

type PlaybackRow = NonNullable<Awaited<ReturnType<AudiobookRepository['findPlaybackState']>>>;

interface ManifestContext {
  manifest: AudiobookManifest;
  positionsKey: string;
  layout: ReturnType<typeof audiobookLayout<AudioFileRow>>;
  legacyKey: string;
  libraryId: number;
  hasCompleteDurations: boolean;
}

@Injectable()
export class AudiobookService {
  constructor(
    private readonly repo: AudiobookRepository,
    private readonly bookService: BookService,
    private readonly audiobookChapters: AudiobookChaptersService,
    private readonly achievementEvents: AchievementEventsService,
  ) {}

  async getManifest(bookId: number, user: RequestUser): Promise<AudiobookManifest> {
    return (await this.loadManifestContext(bookId, user)).manifest;
  }

  async getAsset(bookId: number, assetId: string, user: RequestUser) {
    await this.bookService.verifyBookAccess(bookId, user);
    const row = await this.repo.findAsset(bookId, this.publicIdFromAssetId(assetId));
    if (!row || !row.format || !isAudioFormat(row.format)) throw new NotFoundException('Audiobook asset not found');
    const file = await this.bookService.getFileInfo(row.id, user);
    return {
      id: row.id,
      path: file.path,
      format: file.format,
      size: file.size,
      mtimeMs: file.mtimeMs,
    };
  }

  async getPlaybackState(bookId: number, user: RequestUser): Promise<AudiobookPlaybackState | null> {
    const context = await this.loadManifestContext(bookId, user);
    const row = await this.repo.findPlaybackState(user.id, bookId);
    if (!row) return null;
    return this.playbackState(context, row);
  }

  private playbackState(context: ManifestContext, row: PlaybackRow): AudiobookPlaybackState | null {
    const { files, preferred } = context.layout;
    const file = files.find((candidate) => candidate.id === row.currentFileId);
    if (!file) return null;
    const offset = Math.max(0, Math.round(row.positionSeconds * 1000));
    const positionMs = preferred ? this.versionPositionMs(file, offset, context.manifest.totalDurationMs) : offset;
    const percentage = preferred ? (positionMs / context.manifest.totalDurationMs) * 100 : row.percentage;
    return {
      assetId: this.assetId((preferred ?? file).publicId),
      positionMs,
      percentage,
      completed: percentage >= 100,
      capturedAt: row.capturedAt.toISOString(),
      revision: row.revision,
      manifestRevision: preferred ? context.manifest.revision : (row.manifestRevision ?? context.manifest.revision),
      clientKind: row.clientKind ?? null,
    };
  }

  private versionPositionMs(file: AudioFileRow, offset: number, total: number): number {
    // Preserve the offset, treating the rounded end of either encoding as completion.
    return offset >= file.durationSeconds! * 1000 ? total : Math.min(offset, total);
  }

  async putPlaybackState(
    bookId: number,
    dto: PutAudiobookPlaybackStateDto,
    user: RequestUser,
    userAgent?: string,
    savedFrom: string | null = null,
  ): Promise<AudiobookPlaybackState> {
    const context = await this.loadManifestContext(bookId, user);
    const { files, tracks, preferred } = context.layout;
    const source = files.find((file) => this.assetId(file.publicId) === dto.assetId);
    let manifestRevision = dto.manifestRevision;
    if (manifestRevision !== context.manifest.revision) {
      // A chapter edit or a tag write changes the revision without moving any audio, and released
      // iOS never recovers from a 412, so a revision with today's track layout is still accepted.
      const compatibleKeys = preferred && source ? [context.legacyKey, computeAudiobookPositionsKey([source])] : [];
      if (!(await this.audiobookChapters.isPositionCompatible(bookId, manifestRevision, context.positionsKey, compatibleKeys))) {
        throw new PreconditionFailedException('Audiobook manifest has changed');
      }
      manifestRevision = context.manifest.revision;
    }
    if (!source) throw new BadRequestException('assetId does not belong to this audiobook');
    const file = preferred ?? source;
    const fileIndex = tracks.indexOf(file);

    const previous = await this.repo.findPlaybackState(user.id, bookId);
    if (previous?.operationId === dto.operationId) {
      const existing = this.playbackState(context, previous);
      if (!existing) throw new PreconditionFailedException('Audiobook manifest has changed');
      await this.bookService.syncEbookProgressForAudiobookPlayback(
        user,
        bookId,
        previous.currentFileId,
        preferred ? existing.positionMs / 1000 : previous.positionSeconds,
        existing.percentage,
        previous.capturedAt,
        savedFrom,
      );
      return existing;
    }

    const asset = context.manifest.assets[fileIndex]!;
    const sourceDurationMs = preferred ? source.durationSeconds! * 1000 : asset.durationMs;
    if (sourceDurationMs !== null && dto.positionMs > sourceDurationMs + DURATION_SLACK_MS) {
      throw new BadRequestException('positionMs exceeds the asset duration');
    }
    const positionMs = preferred
      ? this.versionPositionMs(source, dto.positionMs, context.manifest.totalDurationMs)
      : asset.durationMs === null
        ? dto.positionMs
        : Math.min(dto.positionMs, asset.durationMs);
    const elapsedBefore = context.manifest.assets.slice(0, fileIndex).reduce((sum, item) => sum + (item.durationMs ?? 0), 0);
    const absolutePositionMs = elapsedBefore + positionMs;
    const totalDurationMs = context.manifest.totalDurationMs;
    const measured = context.hasCompleteDurations;
    const percentage =
      totalDurationMs > 0
        ? Math.max(0, Math.min(measured ? 100 : ESTIMATED_PERCENTAGE_CEILING, (absolutePositionMs / totalDurationMs) * 100))
        : (previous?.percentage ?? 0);
    const values = {
      currentFileId: file.id,
      positionSeconds: positionMs / 1000,
      percentage,
      capturedAt: new Date(dto.capturedAt),
      operationId: dto.operationId,
      manifestRevision,
      clientKind: audiobookClientKind(userAgent),
    };
    const saved =
      dto.baseRevision === 0
        ? await this.repo.createPlaybackState(user.id, bookId, values)
        : await this.repo.updatePlaybackState(user.id, bookId, dto.baseRevision, values);
    if (!saved) throw new ConflictException('Playback state revision conflict');

    // An estimate can run well ahead of the listener, so only a measured percentage moves the read
    // status. Finishing a book on an estimate is what the duration check exists to prevent.
    if (measured) {
      const strongRereadEvidence = await this.isRereadEvidence(bookId, previous, percentage, context);
      await this.bookService.autoUpdateReadStatusForProgress(
        user.id,
        { bookId, libraryId: context.libraryId },
        percentage,
        strongRereadEvidence ? { origin: 'bookorbit', strongRereadEvidence: true } : {},
      );
    }
    await this.bookService.syncEbookProgressForAudiobookPlayback(
      user,
      bookId,
      values.currentFileId,
      values.positionSeconds,
      percentage,
      saved.capturedAt,
      savedFrom,
    );
    if (!previous || Math.round(previous.percentage) !== Math.round(saved.percentage)) {
      this.achievementEvents.emit(AUDIOBOOK_PROGRESS_CHANGED_EVENT, { userId: user.id, bookId });
    }
    return {
      assetId: asset.assetId,
      positionMs,
      percentage,
      completed: percentage >= 100,
      capturedAt: saved.capturedAt.toISOString(),
      revision: saved.revision,
      manifestRevision,
      clientKind: values.clientKind,
    };
  }

  async deletePlaybackState(bookId: number, user: RequestUser): Promise<void> {
    await this.bookService.verifyBookAccess(bookId, user);
    await this.repo.deletePlaybackState(user.id, bookId);
  }

  async listBookmarks(bookId: number, user: RequestUser): Promise<AudiobookBookmark[]> {
    await this.bookService.verifyBookAccess(bookId, user);
    const rows = await this.repo.findAudioBookmarks(user.id, bookId);
    if (!rows.length) return [];
    const layout = audiobookLayout(await this.repo.findAudioFiles(bookId));
    return rows.map((row) => this.mapBookmark(row, layout)).sort((a, b) => a.positionMs - b.positionMs);
  }

  async createBookmark(bookId: number, dto: CreateAudiobookBookmarkDto, user: RequestUser): Promise<AudiobookBookmark> {
    const context = await this.loadManifestContext(bookId, user);
    const totalDurationMs = context.manifest.totalDurationMs;
    const positionMs = this.bookmarkPositionMs(dto.positionMs, context.layout);
    if (totalDurationMs > 0 && positionMs > totalDurationMs + DURATION_SLACK_MS) {
      throw new BadRequestException('positionMs exceeds the audiobook duration');
    }
    // Chapter ids change with every chapter edit, so a player still holding the previous manifest
    // names one that no longer exists. The position is what matters; keep the bookmark without it.
    const chapterId = dto.chapterId && context.manifest.chapters.some((chapter) => chapter.id === dto.chapterId) ? dto.chapterId : null;
    const row = await this.repo.createAudioBookmark(user.id, bookId, {
      clientId: dto.clientId,
      positionSeconds: (totalDurationMs > 0 ? Math.min(positionMs, totalDurationMs) : positionMs) / 1000,
      chapterId,
      title: dto.title,
      note: dto.note ?? null,
    });
    if (!row) throw new ConflictException('Audiobook bookmark already exists');
    return this.mapBookmark(row, context.layout);
  }

  async updateBookmark(bookId: number, bookmarkId: string, dto: UpdateAudiobookBookmarkDto, user: RequestUser): Promise<AudiobookBookmark> {
    await this.bookService.verifyBookAccess(bookId, user);
    if (dto.title === undefined && dto.note === undefined) {
      throw new BadRequestException('At least one bookmark field is required');
    }
    const row = await this.repo.updateAudioBookmark(user.id, bookId, bookmarkId, dto);
    if (!row) throw new NotFoundException('Audiobook bookmark not found');
    return this.mapBookmark(row, audiobookLayout(await this.repo.findAudioFiles(bookId)));
  }

  async deleteBookmark(bookId: number, bookmarkId: string, user: RequestUser): Promise<void> {
    await this.bookService.verifyBookAccess(bookId, user);
    if (!(await this.repo.deleteAudioBookmark(user.id, bookId, bookmarkId))) {
      throw new NotFoundException('Audiobook bookmark not found');
    }
  }

  /**
   * Falling ten points means the listener went back, but only between figures taken on the same
   * tracks. One saved before a track was measured, added or replaced is not comparable, and an
   * estimate is often ahead of the measured figure that replaces it. A position saved without a
   * revision came through the older progress endpoint and keeps the plain comparison.
   */
  private async isRereadEvidence(bookId: number, previous: PlaybackRow | null, percentage: number, context: ManifestContext): Promise<boolean> {
    if (previous === null) return false;
    const priorPercentage = context.layout.preferred ? this.playbackState(context, previous)?.percentage : previous.percentage;
    if (priorPercentage == null || priorPercentage - percentage < 10) return false;
    if (previous.manifestRevision === null) return true;
    return this.audiobookChapters.isPositionCompatible(bookId, previous.manifestRevision, context.positionsKey);
  }

  private async loadManifestContext(bookId: number, user: RequestUser): Promise<ManifestContext> {
    await this.bookService.verifyBookAccess(bookId, user);
    const [detail, rows] = await Promise.all([this.bookService.getDetail(bookId, user), this.repo.findAudioFiles(bookId)]);
    const current = await this.audiobookChapters.currentRevision(bookId, rows);
    if (!current) throw new NotFoundException('Book has no audiobook assets');
    const { revision, positionsKey, layout, legacyKey } = current;
    const assets = layout.tracks.map<AudiobookManifestAsset>((file, sequence) => ({
      assetId: this.assetId(file.publicId),
      fileId: file.id,
      sequence,
      format: file.format!,
      durationMs: file.durationSeconds === null ? null : Math.round(file.durationSeconds * 1000),
      sizeBytes: file.sizeBytes,
      etag: createHash('sha256')
        .update(`${file.publicId}:${file.sizeBytes ?? ''}:${file.mtime?.getTime() ?? ''}`)
        .digest('hex'),
    }));
    const hasCompleteDurations = assets.every((asset) => asset.durationMs !== null && asset.durationMs > 0);
    const measuredDurationMs = assets.reduce((sum, asset) => sum + (asset.durationMs ?? 0), 0);
    const totalDurationMs = audiobookTotalDurationMs(measuredDurationMs, hasCompleteDurations, detail.audioMetadata?.durationSeconds);
    const chapters = this.buildChapters(bookId, revision, detail.audioMetadata?.chapters ?? [], assets, totalDurationMs);
    return {
      libraryId: detail.libraryId,
      positionsKey,
      layout,
      legacyKey,
      hasCompleteDurations,
      manifest: {
        schema: AUDIOBOOK_MANIFEST_SCHEMA,
        schemaVersion: AUDIOBOOK_MANIFEST_VERSION,
        revision,
        book: {
          id: bookId,
          title: detail.title ?? basename(detail.folderPath),
          authors: detail.authors.map((author) => author.name),
          narrators: detail.audioMetadata?.narrators.map((narrator) => narrator.name) ?? [],
          hasCover: detail.coverSource !== null,
        },
        assets,
        chapters,
        totalDurationMs,
      },
    };
  }

  private buildChapters(
    bookId: number,
    revision: string,
    chapters: { title: string; startMs: number }[],
    assets: AudiobookManifestAsset[],
    totalDurationMs: number,
  ): AudiobookManifestChapter[] {
    return [...chapters]
      .sort((left, right) => left.startMs - right.startMs)
      .map((chapter, sequence, ordered) => {
        const startMs = Math.max(0, Math.round(chapter.startMs));
        const endMs = Math.max(startMs, Math.round(ordered[sequence + 1]?.startMs ?? totalDurationMs));
        let elapsed = 0;
        let assetIndex = 0;
        for (let index = 0; index < assets.length; index += 1) {
          const duration = assets[index]!.durationMs ?? 0;
          if (index === assets.length - 1 || startMs < elapsed + duration) {
            assetIndex = index;
            break;
          }
          elapsed += duration;
        }
        return {
          id: `ch_${createHash('sha256').update(`${bookId}:${revision}:${sequence}:${startMs}`).digest('hex').slice(0, 32)}`,
          title: chapter.title,
          assetId: assets[assetIndex]!.assetId,
          sequence,
          startMs,
          endMs,
          assetOffsetMs: Math.max(0, startMs - elapsed),
        };
      });
  }

  private bookmarkPositionMs(positionMs: number, { files, preferred }: ManifestContext['layout']): number {
    if (!preferred) return positionMs;
    const total = preferred.durationSeconds! * 1000;
    if (positionMs <= total + DURATION_SLACK_MS) return Math.min(positionMs, total);

    // Bookmarks from older clients use the concatenated clock, without an asset ID.
    let offset = positionMs;
    for (const file of files) {
      const length = file.durationSeconds! * 1000;
      if (offset <= length) return this.versionPositionMs(file, offset, total);
      offset -= length;
    }
    return offset <= DURATION_SLACK_MS ? total : positionMs;
  }

  private mapBookmark(row: BookmarkRow, layout: ManifestContext['layout']): AudiobookBookmark {
    return {
      id: row.clientId,
      bookId: row.bookId,
      positionMs: this.bookmarkPositionMs(Math.max(0, Math.round((row.positionSeconds ?? 0) * 1000)), layout),
      chapterId: row.chapterId,
      title: row.title,
      note: row.note,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private assetId(publicId: string): string {
    return `aud_${publicId}`;
  }

  private publicIdFromAssetId(assetId: string): string {
    const publicId = assetId.startsWith('aud_') ? assetId.slice(4) : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(publicId)) {
      throw new NotFoundException('Audiobook asset not found');
    }
    return publicId;
  }
}
