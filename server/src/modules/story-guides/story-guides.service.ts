import { createHash } from 'crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AI_FEATURE_DEFINITIONS,
  AI_JOB_KINDS,
  isContentBookFile,
  Permission,
  STORY_GUIDE_FEATURE,
  type AiJobKind,
  type AiJobModels,
  type StoryGuideBuild,
  type StoryGuideBatchPreview,
  type StoryGuideBuildReason,
  type StoryGuideContentMissing,
  type StoryGuideCounts,
  type StoryGuideCopiesChoice,
  type StoryGuideDeleteAllResponse,
  type StoryGuideEstimate,
  type StoryGuideFixesChoice,
  type StoryGuideHistory,
  type StoryGuideInfo,
  type StoryGuideList,
  type StoryGuideJob,
  type StoryGuideOffer,
  type StoryGuidePendingImport,
  type StoryGuidePayloadV1,
  type StoryGuidePrevious,
  type StoryGuideSource,
  type StoryGuideStatus,
  type StoryGuidesAppInfo,
  type StoryGuidesSummary,
} from '@bookorbit/types';

import { BookChangesService } from '../../common/book-changes/book-changes.service';
import type { RequestUser } from '../../common/types/request-user';
import { rankFilesByFormatPriority } from '../../common/utils/primary-file-selection.utils';
import type { AiJobRow, BookFileTextRow } from '../../db/schema';
import { AiSettingsService, type AiFeatureConfiguration } from '../ai/ai-settings.service';
import { slotsOf } from '../ai-jobs/ai-feature';
import type { AiArtifactInfo } from '../ai-jobs/ai-artifact.repository';
import { mayRun } from '../ai-jobs/ai-job-checks.service';
import { AiJobsService, modelsChanged } from '../ai-jobs/ai-jobs.service';
import { BookService } from '../book/book.service';
import { StoryGuideCopiesRepository } from './copies/story-guide-copies.repository';
import { StoryGuideCopiesService, type StoryGuideCopyOrigin } from './copies/story-guide-copies.service';
import { StoryGuideFixesService } from './fixes/story-guide-fixes.service';
import { StoryGuideFeature, storyGuideBookImage } from './story-guide.feature';
import { guideBody } from './print/guide-body';
import { guideCounts, modelNamesOf } from './sharing/guide-facts';
import { previousGuide, type StoryGuideImportOrigin } from './sharing/imported-guide';
import { StoryGuideSharingRepository } from './sharing/story-guide-sharing.repository';
import { StoryGuideCountsMemo } from './story-guide-counts';
import { StoryGuideEstimator } from './story-guide-estimator.service';
import { StoryGuidesRepository, type StoryGuideBookFile, type StoryGuideListFilter } from './story-guides.repository';
import { isFresh, StoryTextService, storyTextRefusal } from './story-text.service';
import { isStoryTextFormat, type StoryTextFile } from './story-text.types';
import { STORY_GUIDE_LANGUAGES, UNDETERMINED_LANGUAGE } from './text/story-language';

const DEFINITION = AI_FEATURE_DEFINITIONS[STORY_GUIDE_FEATURE];

/** What a build request ended in, with the status to answer either way. */
export type StoryGuideBuildResult = { kind: 'queued' | 'conflict' | 'refused'; status: StoryGuideStatus };

export type StoryGuideContent =
  | { kind: 'found'; body: unknown; etag: string }
  | { kind: 'not-modified'; etag: string }
  | { kind: 'missing'; reason: StoryGuideContentMissing['reason'] };

export interface StoryGuideStatusView {
  status: StoryGuideStatus;
  etag: string;
}

/** The file whose guide is built, updated and rebuilt, with the guide it has. */
interface GuideLead {
  file: StoryTextFile;
  text: BookFileTextRow | null;
  key: string | null;
  artifact: AiArtifactInfo | null;
}

/** Where a guide that was not built for its text came from. */
type GuideOrigin = StoryGuideCopyOrigin | StoryGuideImportOrigin;

/** A book file's guide, and the file builds act on: for a copy, the one it was carried from. */
interface GuideView {
  text: BookFileTextRow | null;
  key: string | null;
  artifact: AiArtifactInfo | null;
  lead: GuideLead | null;
  /** The guide came from another copy whose book the caller can open. */
  follows: boolean;
  /** The guide came from another copy whose text is in no file any more, so nobody can open it. */
  orphaned: boolean;
}

/** The file asked about, and the one whose guide it has: for a copy, the one it follows. */
export interface StoryGuidePlace {
  asked: StoryTextFile;
  lead: StoryTextFile;
  /** The key of the lead's text, and the guide on it. */
  key: string | null;
  artifact: AiArtifactInfo | null;
}

/** Whether the caller sees dollars: app settings managers and superusers. */
function seesCost(user: RequestUser): boolean {
  return user.isSuperuser || user.permissions.includes(Permission.ManageAppSettings);
}

/** What a `language` refusal adds: the book's language when it is known, and the languages a guide can be built in. */
function languageRefusal(text: BookFileTextRow | null): { language?: string; languages: string[] } {
  const language = text?.language && text.language !== UNDETERMINED_LANGUAGE ? text.language : null;
  return { ...(language ? { language } : {}), languages: [...STORY_GUIDE_LANGUAGES] };
}

function etagOf(body: unknown): string {
  return `"${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27)}"`;
}

/** The book's files a story guide can read, in the order the book page would open them. */
export function storyGuideFiles<T extends StoryGuideBookFile>(
  files: readonly T[],
  formatPriority: readonly string[] | null,
  primaryFileId: number | null,
): T[] {
  return rankFilesByFormatPriority(
    files.filter((file) => isContentBookFile(file) && isStoryTextFormat(file.format)),
    formatPriority,
    primaryFileId,
  );
}

/**
 * Story guide status and building, per book file. Status is a cache read: it never reads a book,
 * and a file with no fresh text key is queued for the key job and reported as `checking`.
 */
@Injectable()
export class StoryGuidesService {
  /** What each guide holds, counted once from its payload: status is read on every page view, the payload is not. */
  private readonly counts = new StoryGuideCountsMemo((key) => this.countFor(key));

  constructor(
    private readonly feature: StoryGuideFeature,
    private readonly jobs: AiJobsService,
    private readonly texts: StoryTextService,
    private readonly repository: StoryGuidesRepository,
    private readonly books: BookService,
    private readonly settings: AiSettingsService,
    private readonly fixes: StoryGuideFixesService,
    private readonly estimator: StoryGuideEstimator,
    private readonly bookChanges: BookChangesService,
    private readonly copies: StoryGuideCopiesService,
    private readonly copiesRepository: StoryGuideCopiesRepository,
    private readonly sharing: StoryGuideSharingRepository,
  ) {}

  async status(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuideStatusView> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const status = await this.statusFor(file, user, null);
    return { status, etag: etagOf(status) };
  }

  /** Where a book file's guide lives, for taking it out to a file and bringing one in. Null without a file a guide reads. */
  async place(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuidePlace | null> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const view = file ? await this.view(file, user, null) : null;
    if (!file || !view?.lead) return null;
    const { file: lead, key, artifact } = view.lead;
    return { asked: lead.id === file.id ? lead : await this.fullFile(file), lead, key, artifact };
  }

  async build(bookId: number, fileId: number | undefined, kind: AiJobKind, user: RequestUser): Promise<StoryGuideBuildResult> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const full = file ? await this.texts.file(file.id) : null;
    // A build may read the book now: the caller asked for one.
    const text = full ? await this.texts.current(full) : null;
    if (!file || !text) return { kind: 'refused', status: await this.statusFor(file, user, text) };
    const view = await this.view(file, user, text);
    // A guide that was not built here has nothing an update could reuse: it would cost a whole build.
    if (kind === 'update' && view.lead?.artifact?.origin) return { kind: 'refused', status: await this.statusFor(file, user, text) };
    const lead = view.follows && view.lead ? view.lead.file : { bookId, id: file.id };
    if (view.follows && view.lead) await this.texts.current(view.lead.file);
    const result = await this.jobs.request({
      feature: STORY_GUIDE_FEATURE,
      kind,
      subjectRef: { bookId: lead.bookId, fileId: lead.id },
      actor: user,
    });
    const status = await this.statusFor(file, user, text);
    if (result.kind === 'created') return { kind: 'queued', status };
    return { kind: result.kind, status };
  }

  async batchPreview(bookIds: number[], user: RequestUser): Promise<StoryGuideBatchPreview> {
    await this.books.verifySelectedBooks(bookIds, user);
    const [rows, features] = await Promise.all([this.repository.batchPreviewFiles(bookIds), this.settings.features()]);
    const setting = features[STORY_GUIDE_FEATURE];
    const maxWords = setting.limits.maxWords ?? DEFINITION.limits.maxWords.default;
    const reasons: Record<string, number> = {};
    function skip(reason: string) {
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      return [];
    }
    const byBook = new Map<number, typeof rows>();
    for (const row of rows) {
      const list = byBook.get(row.file.bookId);
      if (list) list.push(row);
      else byBook.set(row.file.bookId, [row]);
    }
    const files = bookIds.flatMap((id) => {
      const candidates = byBook.get(id);
      const first = candidates?.[0];
      if (!setting.enabled) return skip('off');
      if (!candidates || !first) return skip('no-story-text');
      if (first.status === 'missing') return skip('book_missing');
      const file = storyGuideFiles(
        candidates.map((row) => row.file),
        first.formatPriority,
        first.primaryFileId,
      )[0];
      return file ? [file] : skip('no-story-text');
    });
    const textRows = files.length > 0 ? await this.repository.batchPreviewText(files.map(({ id }) => id)) : [];
    const textByFile = new Map(textRows.map((row) => [row.text.fileId, row]));
    const counted = new Set<string>();
    const pricedTexts: BookFileTextRow[] = [];
    let pending = false;

    for (const file of files) {
      const row = textByFile.get(file.id);
      if (!row || !isFresh(row.text, file)) {
        pending = true;
        continue;
      }
      const key = row.text.textKey;
      const refusal = storyTextRefusal(row.text, maxWords);
      if (refusal || !key) {
        skip(refusal ?? 'unreadable');
        continue;
      }
      if (row.artifactKey || row.jobId || counted.has(key)) {
        skip(row.artifactKey ? 'already-guide' : row.jobId ? 'job_active' : 'same-story-text');
        continue;
      }
      counted.add(key);
      pricedTexts.push(row.text);
    }

    const preview: StoryGuideBatchPreview = {
      selected: bookIds.length,
      skipped: Object.values(reasons).reduce((total, count) => total + count, 0),
      reasons,
    };
    if (!seesCost(user)) return preview;
    preview.estimatedCost = null;
    if (!pending && pricedTexts.length > 0) {
      const models = await this.jobs.models(STORY_GUIDE_FEATURE);
      const steps = this.feature.stepsToRun({ kind: 'build', models, artifact: null });
      preview.estimatedCost = await this.estimator.totalCost(pricedTexts, steps);
    }
    return preview;
  }

  async queueBatchItem(bookId: number, jobId: string, user: RequestUser): Promise<string | null> {
    await this.books.verifyBookAccess(bookId, user);
    if (await this.jobs.hasRequestedBuild(STORY_GUIDE_FEATURE, jobId, user)) return null;
    const setting = (await this.settings.features())[STORY_GUIDE_FEATURE];
    if (!setting.enabled) return 'off';
    const [book, files] = await Promise.all([this.repository.findBook(bookId), this.repository.findFiles(bookId)]);
    if (!book || book.status === 'missing') return 'book_missing';
    const file = storyGuideFiles(files, book.formatPriority, book.primaryFileId)[0];
    if (!file) return 'no-story-text';
    const full = await this.texts.file(file.id);
    const text = full ? await this.texts.current(full) : null;
    const key = text?.textKey;
    if (!key || !text) return text?.outcome === 'too-large' ? 'too-large' : 'unreadable';
    if (await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, key)) return 'already-guide';
    if (await this.jobs.isUnfinished(STORY_GUIDE_FEATURE, key)) return 'job_active';
    if (await this.copies.comparing(key)) return 'guide-offer';
    const offer = await this.findOffer(key, user);
    if (offer && !offer.skipped) return 'guide-offer';

    const result = await this.jobs.request({
      feature: STORY_GUIDE_FEATURE,
      kind: 'build',
      subjectRef: { bookId, fileId: file.id },
      actor: user,
      firstBuildId: jobId,
    });
    if (result.kind === 'created') return null;
    return result.kind === 'conflict' ? 'job_active' : result.refusal.reason;
  }

  async retry(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuideStatus> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const lead = file ? ((await this.view(file, user, null)).lead?.file ?? { bookId, id: file.id }) : null;
    if (lead) await this.jobs.retry({ feature: STORY_GUIDE_FEATURE, subjectRef: { bookId: lead.bookId, fileId: lead.id }, actor: user });
    return await this.statusFor(file, user, null);
  }

  async cancel(bookId: number, fileId: number | undefined, user: RequestUser): Promise<StoryGuideStatus> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const key = file ? (await this.view(file, user, null)).lead?.key : null;
    if (key) await this.jobs.cancel({ feature: STORY_GUIDE_FEATURE, subjectKey: key, actor: user });
    return await this.statusFor(file, user, null);
  }

  /**
   * Cancels any unfinished job, then removes the guide from every copy that has it, and its fixes for
   * everyone when asked. Only this copy loses it when that is asked for, or when it came from a copy
   * that others can open and the caller cannot; it then stays away from this one.
   */
  async remove(
    bookId: number,
    fileId: number | undefined,
    choice: { fixes: StoryGuideFixesChoice; copies: StoryGuideCopiesChoice },
    user: RequestUser,
  ): Promise<StoryGuideStatus> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const view = file ? await this.view(file, user, null) : null;
    if (file && view?.key && view.lead?.key) {
      const copyOf = view.artifact?.copyOf ?? null;
      const alone = copyOf !== null && (choice.copies === 'this' || !(view.follows || view.orphaned));
      const target = {
        key: alone ? view.key : (copyOf ?? view.lead.key),
        bookId: alone ? bookId : view.lead.file.bookId,
        fileId: alone ? file.id : view.lead.file.id,
      };
      const { removed } = await this.jobs.remove({
        feature: STORY_GUIDE_FEATURE,
        subjectKey: target.key,
        subjectRef: { bookId: target.bookId, fileId: target.fileId },
        actor: user,
      });
      const keys = [...new Set([view.key, ...removed])];
      if (alone) await this.copiesRepository.choose(view.key, copyOf, 'skip', user.id);
      if (removed.length > 0) await this.copies.keepAway(keys, user.id);
      if (choice.fixes === 'delete') for (const key of keys) await this.fixes.removeForText(key, user);
      await this.copies.changed(keys);
    }
    return await this.statusFor(file, user, null);
  }

  /** Uses the guide the status offers for this file, or keeps it off. Nothing changes when none is offered any more. */
  async match(bookId: number, fileId: number | undefined, use: boolean, user: RequestUser): Promise<StoryGuideStatus> {
    await this.books.verifyBookAccess(bookId, user);
    const file = await this.pickFile(bookId, fileId);
    const view = file ? await this.view(file, user, null) : null;
    const offer = view?.key && !view.artifact ? await this.findOffer(view.key, user) : null;
    if (view?.key && offer) {
      await this.copiesRepository.choose(view.key, offer.sourceKey, use ? 'use' : 'skip', user.id);
      if (use) await this.copies.carryNow(view.key);
    }
    return await this.statusFor(file, user, null);
  }

  /**
   * The guide for a book file, in the newest of the asked formats it can be rendered to, with its
   * fixes for everyone applied. A cache read like status: a file whose text key is not known yet has
   * no guide to send. The tag covers the guide, the format and the fixes revision, so a fix or a
   * Rebuild both change it; a match answers `not-modified` without applying the fixes.
   */
  async content(fileId: number, formats: readonly number[], user: RequestUser, ifNoneMatch?: string): Promise<StoryGuideContent> {
    const file = await this.texts.file(fileId);
    if (!file) throw new NotFoundException(`Book file ${fileId} not found`);
    await this.books.verifyBookAccess(file.bookId, user);
    const text = isStoryTextFormat(file.format) ? await this.texts.cached(file) : null;
    if (!text?.textKey) return { kind: 'missing', reason: 'none' };
    const read = await this.jobs.readArtifact(STORY_GUIDE_FEATURE, text.textKey, formats);
    if (read.kind !== 'found') return { kind: 'missing', reason: read.kind };
    const fixes = await this.fixes.state(text.textKey);
    const etag = `"${read.sha256.slice(0, 32)}.f${read.format}${fixes.revision > 0 ? `.r${fixes.revision}` : ''}"`;
    if (ifNoneMatch === etag) return { kind: 'not-modified', etag };
    const body =
      read.format === 1 && fixes.revision > 0
        ? await this.fixes.apply(text.textKey, read.body as StoryGuidePayloadV1, read.sha256, fixes)
        : read.body;
    return { kind: 'found', body, etag };
  }

  async summary(): Promise<StoryGuidesSummary> {
    const [guides, fixes] = await Promise.all([this.jobs.artifactSummary(STORY_GUIDE_FEATURE), this.fixes.countLive()]);
    return { ...guides, fixes };
  }

  /** One page of stored guides, each with the book it reads and the build that made it. */
  async listGuides(filter: StoryGuideListFilter): Promise<StoryGuideList> {
    const { rows, total } = await this.repository.listGuides(filter);
    const bookIds = [...new Set(rows.map((row) => row.bookId).filter((id): id is number => id !== null))];
    const books = await this.repository.summaries(bookIds);
    return {
      total,
      items: rows.map((row) => {
        const book = row.bookId === null ? undefined : books.get(row.bookId);
        return {
          key: row.key,
          bookId: book ? row.bookId : null,
          fileId: book ? row.fileId : null,
          title: book?.title ?? null,
          byline: book && book.authors.length > 0 ? book.authors.join(', ') : null,
          image: book && row.bookId !== null ? storyGuideBookImage(row.bookId, book.coverUpdatedAt) : null,
          words: row.words,
          kind: isAiJobKind(row.kind) ? row.kind : null,
          builtAt: row.builtAt.toISOString(),
          seconds: row.seconds === null ? null : Math.round(row.seconds),
          cost: row.costMicros === null ? null : row.costMicros / 1_000_000,
          bytes: row.bytes,
          coverage: row.coverage,
          models: row.models,
          copies: row.copies,
          ...(row.origin?.kind === 'import' ? { origin: 'import' as const, modelNames: modelNamesOf(row.origin.models) } : {}),
        };
      }),
    };
  }

  /** What the stored guides took to build, from the jobs that built them. */
  async history(): Promise<StoryGuideHistory> {
    const history = await this.repository.guideHistory();
    return {
      cost: history.costMicros / 1_000_000,
      medianSeconds: history.medianSeconds === null ? null : Math.round(history.medianSeconds),
      models: history.models.map((entry) => ({
        fast: entry.fast,
        careful: entry.careful,
        builds: entry.builds,
        averageSeconds: entry.averageSeconds === null ? null : Math.round(entry.averageSeconds),
        averageCost: entry.averageCostMicros === null ? null : entry.averageCostMicros / 1_000_000,
      })),
    };
  }

  /** `count` must equal the number of guides now; otherwise nothing is removed, fixes included. */
  async removeAll(count: number, fixes: StoryGuideFixesChoice, user: RequestUser): Promise<StoryGuideDeleteAllResponse | { countChanged: number }> {
    const result = await this.jobs.removeAll(STORY_GUIDE_FEATURE, count, user);
    if (result.kind === 'count-changed') return { countChanged: result.count };
    await this.copiesRepository.clear();
    await this.sharing.clearPrevious();
    this.bookChanges.notify({ everyone: true });
    if (fixes === 'delete') await this.fixes.removeAll(user);
    return { deleted: result.removed, cancelled: result.cancelled };
  }

  /** For `app-info`: whether builds are allowed now, and whether any guide exists. */
  async appInfo({ features, slots }: AiFeatureConfiguration): Promise<StoryGuidesAppInfo> {
    const count = await this.jobs.countArtifacts(STORY_GUIDE_FEATURE);
    const ready = DEFINITION.slots.every((slot) => slots[slot].connectionId !== null && slots[slot].model !== null);
    return { building: features[STORY_GUIDE_FEATURE].enabled && ready, served: count > 0 };
  }

  /** Book titles for the jobs of this feature, for the usage page. */
  async jobLabels(jobIds: readonly string[]): Promise<Map<string, string>> {
    const refs = await this.jobs.subjectRefs(jobIds);
    const bookIds = [...new Set([...refs.values()].map((ref) => Number(ref.bookId)).filter(Number.isInteger))];
    const titles = await this.repository.titles(bookIds);
    const labels = new Map<string, string>();
    for (const [jobId, ref] of refs) {
      const title = titles.get(Number(ref.bookId));
      if (title) labels.set(jobId, title);
    }
    return labels;
  }

  /** The asked file when it belongs to the book; otherwise the first one the book page would open. */
  private async pickFile(bookId: number, fileId: number | undefined): Promise<StoryGuideBookFile | null> {
    const [book, files] = await Promise.all([this.repository.findBook(bookId), this.repository.findFiles(bookId)]);
    if (!book) throw new NotFoundException(`Book ${bookId} not found`);
    if (fileId !== undefined) {
      const file = files.find((candidate) => candidate.id === fileId);
      if (!file) throw new NotFoundException(`Book file ${fileId} not found`);
      return file;
    }
    return storyGuideFiles(files, book.formatPriority, book.primaryFileId)[0] ?? null;
  }

  private async fullFile(file: StoryGuideBookFile) {
    const full = await this.texts.file(file.id);
    if (!full) throw new NotFoundException(`Book file ${file.id} not found`);
    return full;
  }

  /**
   * What a file's guide is and whose it is. `known` is a row the caller already read; otherwise only
   * the cache is read. A copy follows the guide it came from while the caller can open its book, so
   * the same book is never built twice and its two guides cannot drift apart.
   */
  private async view(file: StoryGuideBookFile, user: RequestUser, known: BookFileTextRow | null): Promise<GuideView> {
    if (!isContentBookFile(file) || !isStoryTextFormat(file.format)) {
      return { text: null, key: null, artifact: null, lead: null, follows: false, orphaned: false };
    }
    const full = await this.fullFile(file);
    const text = known ?? (await this.texts.cached(full));
    const key = text?.textKey ?? null;
    const artifact = key ? await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, key) : null;
    const own = { text, key, artifact };
    if (!artifact?.copyOf) return { ...own, lead: { file: full, ...own }, follows: false, orphaned: false };
    const files = await this.copiesRepository.filesOfText(artifact.copyOf);
    const source = await this.firstOpen(files, user);
    if (!source) return { ...own, lead: { file: full, ...own }, follows: false, orphaned: files.length === 0 };
    const [sourceText, sourceArtifact] = await Promise.all([this.texts.cached(source), this.jobs.artifactInfo(STORY_GUIDE_FEATURE, artifact.copyOf)]);
    return { ...own, lead: { file: source, text: sourceText, key: artifact.copyOf, artifact: sourceArtifact }, follows: true, orphaned: false };
  }

  /** The first of these files whose book the caller can open. */
  private async firstOpen(files: readonly StoryTextFile[], user: RequestUser): Promise<StoryTextFile | null> {
    const refused = new Set<number>();
    for (const file of files) {
      if (refused.has(file.bookId)) continue;
      try {
        await this.books.verifyBookAccess(file.bookId, user);
        return file;
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        refused.add(file.bookId);
      }
    }
    return null;
  }

  private async sourceInfo(file: StoryTextFile): Promise<StoryGuideSource> {
    const titles = await this.repository.titles([file.bookId]);
    return { bookId: file.bookId, fileId: file.id, format: file.format, title: titles.get(file.bookId) ?? null };
  }

  private async findOffer(textKey: string, user: RequestUser): Promise<(StoryGuideOffer & { sourceKey: string }) | null> {
    for (const offer of await this.copiesRepository.offers(textKey)) {
      const file = await this.firstOpen(await this.copiesRepository.filesOfText(offer.sourceKey), user);
      if (!file) continue;
      return {
        sourceKey: offer.sourceKey,
        source: await this.sourceInfo(file),
        located: offer.located ?? 0,
        gap: offer.reason === 'gap',
        missing: offer.missing ?? [],
        skipped: offer.choice === 'skip',
      };
    }
    return null;
  }

  /** The status for a file. `known` is a row the caller already read; otherwise only the cache is read. */
  private async statusFor(file: StoryGuideBookFile | null, user: RequestUser, known: BookFileTextRow | null): Promise<StoryGuideStatus> {
    const canManage = mayRun(user, this.feature);
    const view = file ? await this.view(file, user, known) : null;
    const lead = view?.lead ?? null;
    const [jobStatus, own, models] = await Promise.all([
      lead?.key ? this.jobs.status(STORY_GUIDE_FEATURE, lead.key) : Promise.resolve(null),
      this.settings.features().then((features) => features[STORY_GUIDE_FEATURE]),
      this.jobs.models(STORY_GUIDE_FEATURE),
    ]);
    const text = lead?.text ?? null;
    // What an update would start from: the guide itself, or the one a copy follows. One that was not built here has no update.
    const basis = jobStatus?.artifact && !jobStatus.artifact.origin ? jobStatus.artifact : null;
    const guide = view?.artifact ? await this.guideInfo(view, basis, models, canManage) : null;
    if (guide && canManage && view?.key) guide.orphanedFixes = await this.fixes.orphanCount(view.key);
    const job = jobStatus?.job
      ? await this.jobInfo(jobStatus.job, jobStatus.ahead, canManage, seesCost(user), { text, artifact: jobStatus.artifact, models })
      : null;

    // A guide of another copy may be on its way; nobody should pay for one meanwhile.
    const arriving = view?.key && !view.artifact && !job ? await this.copies.comparing(view.key) : false;
    if (view?.key && !view.artifact) this.copies.notice(view.key);

    const maxWords = own.limits.maxWords ?? DEFINITION.limits.maxWords.default;
    const reason = this.buildReason(lead !== null, own.enabled, arriving ? null : text, maxWords);
    const build: StoryGuideBuild = !canManage
      ? { allowed: false }
      : reason
        ? { allowed: false, reason, ...(reason === 'too-long' ? { limit: maxWords } : {}), ...(reason === 'language' ? languageRefusal(text) : {}) }
        : { allowed: true };

    const status: StoryGuideStatus = { fileId: file?.id ?? null, textKey: view?.key ?? null, canManage, build, guide, job };
    if (canManage && text && !reason) {
      const cost = seesCost(user);
      status.estimate = await this.estimateFor(text, 'build', models, null, cost);
      if (guide && (guide.outdated || guide.modelsChanged) && basis) {
        status.updateEstimate = await this.estimateFor(text, 'update', models, basis, cost);
        delete status.updateEstimate.words;
      }
    }
    if (canManage && view?.key && !guide && !job && !arriving) {
      const found = await this.findOffer(view.key, user);
      if (found) {
        const { source, located, gap, missing, skipped } = found;
        status.offer = { source, located, gap, missing, skipped };
      }
    }
    if (canManage && file) {
      const pending = await this.sharing.pending(user.id, file.bookId);
      if (pending) status.pendingImport = { id: pending.id, status: pending.status as StoryGuidePendingImport['status'], fileName: pending.fileName };
      const previous = lead?.key && !(job && job.state !== 'failed') ? await this.previousFor(lead.key, lead.artifact) : null;
      if (previous) status.previous = previous;
    }
    return status;
  }

  /** The guide an import replaced, while what took its place is still there or nothing is. */
  private async previousFor(key: string, artifact: AiArtifactInfo | null): Promise<StoryGuidePrevious | null> {
    const kept = await this.sharing.previousInfo(key);
    if (!kept || (artifact && artifact.sha256 !== kept.replacedBy)) return null;
    return previousGuide(kept);
  }

  private buildReason(readable: boolean, enabled: boolean, text: BookFileTextRow | null, maxWords: number): StoryGuideBuildReason | null {
    if (!readable) return 'no-text-file';
    if (!enabled) return 'off';
    if (!text) return 'checking';
    return storyTextRefusal(text, maxWords);
  }

  /** From the payload in the format every client reads, which holds the whole guide; null when it cannot be read now. */
  private async countFor(key: string): Promise<StoryGuideCounts | null> {
    const read = await this.jobs.readArtifact(STORY_GUIDE_FEATURE, key, [1]);
    return read.kind === 'found' ? guideCounts(guideBody(read.body as StoryGuidePayloadV1)) : null;
  }

  /** `basis` is the guide an update starts from; without one nothing is offered. */
  private async guideInfo(view: GuideView, basis: AiArtifactInfo | null, current: AiJobModels, canManage: boolean): Promise<StoryGuideInfo> {
    const artifact = view.artifact!;
    const origin = artifact.origin as unknown as GuideOrigin | null;
    const info: StoryGuideInfo = {
      builtAt: origin?.builtAt ?? artifact.builtAt.toISOString(),
      ...(canManage ? { models: basis?.models ?? null } : {}),
      ...(canManage && origin && !basis ? { modelNames: modelNamesOf(origin.models) } : {}),
      coverage: artifact.coverage,
      format: artifact.format,
      outdated: basis !== null && basis.pipeline !== this.feature.pipeline,
      modelsChanged: basis !== null && modelsChanged(basis.models, current, slotsOf(this.feature)),
    };
    const counts = view.key ? await this.counts.get(artifact.sha256, view.key) : null;
    if (counts) info.counts = counts;
    if (origin) {
      info.origin = origin.kind;
      if (origin.kind === 'import') info.importedAt = origin.importedAt;
      else if (view.follows && view.lead) info.source = await this.sourceInfo(view.lead.file);
    }
    if (canManage && view.key) {
      if (!artifact.copyOf || view.follows) info.copies = await this.copiesRepository.countCopies(artifact.copyOf ?? view.key);
      else if (view.orphaned) info.copies = Math.max(0, (await this.copiesRepository.countCopies(artifact.copyOf!)) - 1);
    }
    return info;
  }

  private async jobInfo(
    row: AiJobRow,
    ahead: number | null,
    canManage: boolean,
    withCost: boolean,
    context: { text: BookFileTextRow | null; artifact: AiArtifactInfo | null; models: AiJobModels },
  ): Promise<StoryGuideJob> {
    const state = row.status as StoryGuideJob['state'];
    const job: StoryGuideJob = { kind: row.kind as AiJobKind, state, phase: row.phase };
    if (!canManage) return job;
    if (withCost && row.costMicros !== null) job.spentCost = Math.round(row.costMicros / 100) / 10_000;
    if (state === 'paused' || state === 'failed') {
      // Apps released before `quota` existed read an unknown reason on a paused job as a failure.
      job.reason = row.reason === 'quota' ? 'provider-down' : row.reason;
      if (row.reason === 'quota') job.quota = (await this.jobs.quotaWait(row)) ?? {};
    }
    if (state === 'queued' && ahead !== null) job.position = ahead + 1;
    if (state === 'running') {
      job.done = row.done;
      job.total = row.total;
      job.minutesLeft = context.text ? await this.minutesLeft(row, context.text, context.artifact, context.models) : null;
    }
    return job;
  }

  /** From the job's progress and the speed its own models have shown, not from the clock. */
  private minutesLeft(row: AiJobRow, text: BookFileTextRow, artifact: AiArtifactInfo | null, current: AiJobModels): Promise<number | null> {
    const models: AiJobModels = { ...current, ...row.models };
    const steps = this.feature.stepsToRun({
      kind: row.kind as AiJobKind,
      models,
      artifact: artifact ? { pipeline: artifact.pipeline, generation: artifact.generation, models: artifact.models } : null,
    });
    return this.estimator.minutesLeft(text, steps, models, {
      order: this.feature.steps.map((step) => step.id),
      phase: row.phase,
      done: row.done,
      total: row.total,
    });
  }

  private async estimateFor(
    text: BookFileTextRow,
    kind: AiJobKind,
    models: AiJobModels,
    artifact: AiArtifactInfo | null,
    withCost: boolean,
  ): Promise<StoryGuideEstimate> {
    const steps = this.feature.stepsToRun({
      kind,
      models,
      artifact: artifact ? { pipeline: artifact.pipeline, generation: artifact.generation, models: artifact.models } : null,
    });
    const estimate = await this.estimator.estimate(text, steps, models);
    return { words: estimate.words, minutes: estimate.minutes, ...(withCost ? { cost: estimate.cost } : {}) };
  }
}

function isAiJobKind(kind: string | null): kind is AiJobKind {
  return kind !== null && (AI_JOB_KINDS as readonly string[]).includes(kind);
}
