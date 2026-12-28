import 'reflect-metadata';

vi.mock('../app-settings/app-settings.module', () => ({ AppSettingsModule: class AppSettingsModule {} }));
vi.mock('../embedding/embedding.module', () => ({ EmbeddingModule: class EmbeddingModule {} }));
vi.mock('../file-write/file-write.module', () => ({ FileWriteModule: class FileWriteModule {} }));
vi.mock('../library/library.module', () => ({ LibraryModule: class LibraryModule {} }));
vi.mock('../metadata/metadata.module', () => ({ MetadataModule: class MetadataModule {} }));
vi.mock('../metadata-fetch/metadata-fetch.module', () => ({ MetadataFetchModule: class MetadataFetchModule {} }));
vi.mock('../user-book-note/user-book-note.module', () => ({ UserBookNoteModule: class UserBookNoteModule {} }));

import { MODULE_METADATA } from '@nestjs/common/constants';
import { SelfWriteRegistryModule } from '../../common/self-write-registry.module';

import { LibraryModule } from '../library/library.module';
import { BookListingRegistry } from './book-listing.registry';
import { BookQueryBuilder } from './book-query-builder.service';
import { BookReadService } from './book-read.service';
import { BookSortBuilder } from './book-sort-builder.service';
import { BookController } from './book.controller';
import { BookEmbedAudioCoverBulkHandler, BookReExtractCoverBulkHandler, BookRefreshMetadataBulkHandler } from './book-bulk-run-handlers';
import { BookJobSubjectsRepository } from './book-job-subjects.repository';
import { BookResetSortTitleBulkHandler } from './book-sort-title-bulk-handler';
import { BookSortTitleRepository } from './book-sort-title.repository';
import { BookSortTitleService } from './book-sort-title.service';
import { BookJobSubjects } from './book-job-subjects.service';
import { BookModule } from './book.module';
import { BookRepository } from './book.repository';
import { BookLinkMembersRepository } from './book-link-members.repository';
import { BookService } from './book.service';
import { BookAuthorSortKeyBackfillService } from './book-author-sort-key-backfill.service';
import { BookSortTitleBackfillService } from './book-sort-title-backfill.service';
import { EpubMediaOverlayBackfillService } from './epub-media-overlay-backfill.service';
import { JumpBucketsCache } from './jump-buckets-cache.service';
import { NarrationTimingsController } from './narration-timings/narration-timings.controller';
import { NarrationTimingsService } from './narration-timings/narration-timings.service';
import { ReadingAttemptController } from './reading-attempt.controller';
import { ReadingProgressController } from './reading-progress.controller';
import { ReadingProgressService } from './reading-progress.service';
import { AudiobookEbookProgressSyncService } from './audiobook-ebook-progress-sync.service';
import { DeliveryArtifactService } from './delivery-artifact.service';
import { DeliveryArtifactRepository } from './delivery-artifact.repository';
import { DeliveryHashRegistrationService } from './delivery-hash-registration.service';
import { DeliverySelectionService } from './delivery-selection.service';
import { AudiolessEpubService } from './audioless-epub.service';

describe('BookModule', () => {
  it('imports the shared registry used by the file watcher', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, BookModule)).toContain(SelfWriteRegistryModule);
  });

  it('registers expected controller/providers/exports', () => {
    expect(Reflect.getMetadata('controllers', BookModule)).toEqual([
      BookController,
      NarrationTimingsController,
      ReadingAttemptController,
      ReadingProgressController,
    ]);
    expect(Reflect.getMetadata('providers', BookModule)).toEqual([
      BookService,
      BookRefreshMetadataBulkHandler,
      BookReExtractCoverBulkHandler,
      BookEmbedAudioCoverBulkHandler,
      BookResetSortTitleBulkHandler,
      BookSortTitleService,
      BookSortTitleRepository,
      BookRepository,
      BookJobSubjects,
      BookJobSubjectsRepository,
      BookLinkMembersRepository,
      BookListingRegistry,
      BookReadService,
      BookSortBuilder,
      BookQueryBuilder,
      JumpBucketsCache,
      NarrationTimingsService,
      BookAuthorSortKeyBackfillService,
      BookSortTitleBackfillService,
      EpubMediaOverlayBackfillService,
      AudiobookEbookProgressSyncService,
      AudiolessEpubService,
      DeliveryArtifactService,
      DeliveryArtifactRepository,
      DeliverySelectionService,
      DeliveryHashRegistrationService,
      ReadingProgressService,
    ]);
    // AudiolessEpubService is exported so the Kobo download path can strip narration itself,
    // without routing through BookService and its RequestUser-based access checks.
    expect(Reflect.getMetadata('exports', BookModule)).toEqual([
      BookService,
      BookJobSubjects,
      BookListingRegistry,
      BookReadService,
      BookQueryBuilder,
      AudiolessEpubService,
      DeliveryArtifactService,
      DeliverySelectionService,
    ]);
  });

  it('keeps library module in forwardRef imports', () => {
    const imports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, BookModule) as Array<{ forwardRef?: () => unknown }>;
    const forwardRefImport = imports.find((entry) => typeof entry?.forwardRef === 'function');

    expect(forwardRefImport).toBeDefined();
    expect(forwardRefImport?.forwardRef?.()).toBe(LibraryModule);
  });
});
