import 'reflect-metadata';
import { CommonModule } from '../../common/common.module';
import { SelfWriteRegistryModule } from '../../common/self-write-registry.module';

vi.mock('../auth/auth.module', () => ({ AuthModule: class AuthModule {} }));
vi.mock('../book-metadata-fetch/book-metadata-fetch.module', () => ({ BookMetadataFetchModule: class BookMetadataFetchModule {} }));
vi.mock('../metadata/metadata.module', () => ({ MetadataModule: class MetadataModule {} }));
vi.mock('../notification/notification.module', () => ({ NotificationModule: class NotificationModule {} }));
vi.mock('../achievement/achievement.module', () => ({ AchievementModule: class AchievementModule {} }));

import { AchievementModule } from '../achievement/achievement.module';
import { AuthModule } from '../auth/auth.module';
import { BookConsolidationModule } from '../book-consolidation/book-consolidation.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { BookMetadataFetchModule } from '../book-metadata-fetch/book-metadata-fetch.module';
import { JobsModule } from '../jobs/jobs.module';
import { MetadataModule } from '../metadata/metadata.module';
import { NotificationModule } from '../notification/notification.module';
import { ReadingAttemptEventsModule } from '../user-book-status/reading-attempt-events.module';
import { BookChangesEventListener } from './book-changes-event-listener.service';
import { BookChangesRelay } from './book-changes-relay.service';
import { FileEventProcessorService } from './file-event-processor.service';
import { FileWatcherService } from './file-watcher.service';
import { LibraryScanJobSource } from './library-scan-job-source';
import { RegexMetadataReapplyService } from './regex-metadata-reapply.service';
import { ScanGateway } from './scan.gateway';
import { ScanJobHousekeepingService } from './scan-job-housekeeping.service';
import { ScanJobStore } from './scan-job-store.service';
import { ScannerController } from './scanner.controller';
import { ScannerModule } from './scanner.module';
import { ScannerRepository } from './scanner.repository';
import { ScannerService } from './scanner.service';

describe('ScannerModule', () => {
  it('registers expected imports/controllers/providers/exports', () => {
    const imports = Reflect.getMetadata('imports', ScannerModule) as unknown[];
    expect(imports[0]).toBe(MetadataModule);
    expect(imports[1]).toBe(BookCoverStoreModule);
    expect(imports[2]).toBe(AuthModule);
    expect(imports[3]).toBe(AchievementModule);
    expect(imports[4]).toBe(SelfWriteRegistryModule);
    expect(imports[5]).toBe(CommonModule);
    expect(imports[6]).toEqual(expect.objectContaining({ forwardRef: expect.any(Function) }));
    expect(imports[7]).toEqual(expect.objectContaining({ forwardRef: expect.any(Function) }));
    expect(imports[8]).toBe(BookConsolidationModule);
    expect(imports[9]).toBe(JobsModule);
    expect(imports[10]).toBe(ReadingAttemptEventsModule);
    expect(imports).toHaveLength(11);

    expect(Reflect.getMetadata('controllers', ScannerModule)).toEqual([ScannerController]);
    expect(Reflect.getMetadata('providers', ScannerModule)).toEqual([
      ScannerService,
      ScannerRepository,
      ScanGateway,
      ScanJobStore,
      FileEventProcessorService,
      FileWatcherService,
      RegexMetadataReapplyService,
      ScanJobHousekeepingService,
      LibraryScanJobSource,
      BookChangesEventListener,
      BookChangesRelay,
    ]);
    expect(Reflect.getMetadata('exports', ScannerModule)).toEqual([ScannerService, FileWatcherService, ScanGateway]);
  });

  it('wires NotificationModule and BookMetadataFetchModule via forwardRef to avoid circular import issues', () => {
    const imports = Reflect.getMetadata('imports', ScannerModule) as Array<{ forwardRef?: () => unknown }>;
    const forwardRefs = imports.filter((entry) => typeof entry?.forwardRef === 'function');
    const resolved = forwardRefs.map((entry) => entry.forwardRef?.());
    expect(resolved).toContain(NotificationModule);
    expect(resolved).toContain(BookMetadataFetchModule);
  });
});
