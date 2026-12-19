import { Module, forwardRef } from '@nestjs/common';

import { BookModule } from '../book/book.module';
import { EmailModule } from '../email/email.module';
import { LibraryModule } from '../library/library.module';
import { RemarkableController } from './remarkable.controller';
import { RemarkableClientService } from './remarkable-client.service';
import { RemarkableConverterService } from './remarkable-converter.service';
import { RemarkableProgressSyncService } from './remarkable-progress-sync.service';
import { RemarkableRepository } from './remarkable.repository';
import { RemarkableSendService } from './remarkable-send.service';
import { RemarkableSettingsService } from './remarkable-settings.service';
import { RemarkableSshService } from './remarkable-ssh.service';

@Module({
  imports: [EmailModule, forwardRef(() => BookModule), forwardRef(() => LibraryModule)],
  controllers: [RemarkableController],
  providers: [
    RemarkableRepository,
    RemarkableClientService,
    RemarkableSshService,
    RemarkableConverterService,
    RemarkableSettingsService,
    RemarkableSendService,
    RemarkableProgressSyncService,
  ],
  exports: [RemarkableSettingsService, RemarkableSendService, RemarkableProgressSyncService],
})
export class RemarkableModule {}
