import { createHash, randomUUID } from 'node:crypto';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import type { StoryGuidePayloadV1, StoryGuideStatus } from '@bookorbit/types';
import { BlobReader, BlobWriter, TextReader, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { and, eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';

import * as schema from '../../../src/db/schema';
import { AI_JOB_CHANGED, AiJobChanges } from '../../../src/modules/ai-jobs/ai-job-changes.service';
import { StoryGuideCopiesService } from '../../../src/modules/story-guides/copies/story-guide-copies.service';
import { StoryTextService } from '../../../src/modules/story-guides/story-text.service';
import { FIXTURES_DIR } from '../../../src/modules/story-guides/testing/story-guide-fixtures';
import {
  authHeader,
  locateBookByAbsolutePath,
  triggerAndWaitForLibraryScan,
  type AuthorizationMatrixE2EContext,
  type CreatedLibrary,
  type LocatedBookFile,
  type TestUserSession,
} from '../authorization-matrix/authorization-matrix-harness';

const FEATURE = 'story-guides';

export type Method = 'GET' | 'PUT' | 'POST' | 'DELETE';

/** The fixture EPUB with one of its chapters emptied, or with another word in it, so it is another text. */
export async function editedEpub(path: string, edit: (name: string, text: string) => string): Promise<void> {
  const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(await readFile(join(FIXTURES_DIR, 'a-study-in-scarlet.epub')))), {
    useWebWorkers: false,
  });
  const out = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  for (const entry of await zip.getEntries()) {
    if (entry.directory) continue;
    if (/\.(xhtml|opf)$/.test(entry.filename)) {
      await out.add(entry.filename, new TextReader(edit(entry.filename, await entry.getData(new TextWriter()))));
    } else {
      await out.add(entry.filename, new BlobReader(await entry.getData(new BlobWriter())), { level: entry.filename === 'mimetype' ? 0 : 5 });
    }
  }
  await writeFile(path, await out.close());
}

export const withoutChapter = (number: number) => (name: string, text: string) =>
  name.endsWith(`-h-${number + 2}.htm.xhtml`) ? text.replace(/<body([^>]*)>[\s\S]*<\/body>/, '<body$1><p>Not in this edition.</p></body>') : text;

/** Copies one of the fixture's files into a library. */
export const fixture = (format: string) => (path: string) => copyFile(join(FIXTURES_DIR, `a-study-in-scarlet.${format}`), path);

/** Story guides of a running server: real files in its libraries, guides stored as a finished build stores them. */
export class StoryGuideHarness {
  readonly copies: StoryGuideCopiesService;
  readonly texts: StoryTextService;

  constructor(private readonly ctx: AuthorizationMatrixE2EContext) {
    this.copies = ctx.app.get(StoryGuideCopiesService);
    this.texts = ctx.app.get(StoryTextService);
  }

  readonly call = (session: TestUserSession | null, method: Method, url: string, payload?: object) =>
    this.ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: session ? authHeader(session.accessToken) : {},
      ...(payload !== undefined ? { payload } : {}),
    });

  readonly status = async (session: TestUserSession, file: LocatedBookFile): Promise<StoryGuideStatus> => {
    const response = await this.call(session, 'GET', `/books/${file.bookId}/story-guide?fileId=${file.bookFileId}`);
    expect(response.statusCode).toBe(200);
    return response.json<StoryGuideStatus>();
  };

  readonly content = async (session: TestUserSession, file: LocatedBookFile): Promise<StoryGuidePayloadV1 | null> => {
    const response = await this.call(session, 'GET', `/mobile/books/files/${file.bookFileId}/story-guide?format=1`);
    return response.statusCode === 200 ? response.json<StoryGuidePayloadV1>() : null;
  };

  readonly act = async (session: TestUserSession, method: Method, file: LocatedBookFile, path: string, payload?: object) => {
    const response = await this.call(session, method, `/books/${file.bookId}/story-guide${path}`, payload);
    return { code: response.statusCode, status: response.json<StoryGuideStatus>() };
  };

  readonly artifact = async (subjectKey: string) => {
    const [row] = await this.ctx.db
      .select()
      .from(schema.aiArtifacts)
      .where(and(eq(schema.aiArtifacts.feature, FEATURE), eq(schema.aiArtifacts.subjectKey, subjectKey)));
    return row ? { ...row, guide: JSON.parse(gunzipSync(row.payload).toString('utf8')) as StoryGuidePayloadV1 } : null;
  };

  /** Everything the background work has to do now. */
  readonly settle = async () => {
    this.copies.wake();
    await this.copies.idle();
    await this.texts.idle();
    await this.copies.idle();
  };

  /** Stores a guide for a text as a finished build or rebuild does, and says so. */
  readonly build = async (textKey: string, payload: StoryGuidePayloadV1, pipeline = payload.pipeline) => {
    const gz = gzipSync(Buffer.from(JSON.stringify({ ...payload, textKey, pipeline })));
    const values = {
      feature: FEATURE,
      subjectKey: textKey,
      format: 1,
      pipeline,
      generation: 3,
      payload: gz,
      sha256: createHash('sha256').update(gz).digest('hex'),
      size: gz.length,
      coverage: 1,
      models: { fast: { connectionId: 1, model: 'fast-model' }, careful: { connectionId: 1, model: 'careful-model' } },
      copyOf: null,
      origin: null,
      builtAt: new Date(),
    };
    await this.ctx.db
      .insert(schema.aiArtifacts)
      .values(values)
      .onConflictDoUpdate({ target: [schema.aiArtifacts.feature, schema.aiArtifacts.subjectKey], set: values });
    this.ctx.app.get(AiJobChanges).emit(AI_JOB_CHANGED, { id: randomUUID(), feature: FEATURE, subjectRef: {}, requestedBy: null, kind: 'state' });
    await this.settle();
    return values.sha256;
  };

  readonly add = async (library: CreatedLibrary, name: string, write: (path: string) => Promise<unknown>): Promise<LocatedBookFile> => {
    const path = join(library.folderPath, name);
    await write(path);
    await triggerAndWaitForLibraryScan(this.ctx, library.libraryId);
    return await locateBookByAbsolutePath(this.ctx, path);
  };

  readonly keyOf = async (file: LocatedBookFile): Promise<string> => {
    const row = await this.texts.compute(file.bookFileId);
    expect(row?.outcome).toBe('ready');
    return row!.textKey!;
  };

  /** Removes every guide and everything that belongs to one. */
  readonly clear = async () => {
    await this.settle();
    for (const table of [
      schema.storyGuideImports,
      schema.storyGuideImportBatches,
      schema.storyGuidePrevious,
      schema.aiArtifacts,
      schema.aiJobs,
      schema.storyGuideFixes,
      schema.storyGuideMatches,
      schema.storyGuidePrints,
    ])
      await this.ctx.db.delete(table);
  };

  /** Forgets every AI setting, then turns story guides on as an administrator does. */
  readonly turnOn = async (admin: TestUserSession) => {
    await this.ctx.db.delete(schema.appSettings).where(sql`${schema.appSettings.key} like 'ai.%'`);
    const on = await this.call(admin, 'PUT', '/admin/ai/settings/features/story-guides', { enabled: true, confirmPrivacy: true });
    expect(on.statusCode).toBe(200);
  };
}
