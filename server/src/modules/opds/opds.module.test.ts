import 'reflect-metadata';

import { MODULE_METADATA } from '@nestjs/common/constants';

import { CommonModule } from '../../common/common.module';
import { AppSettingsModule } from '../app-settings/app-settings.module';
import { BookModule } from '../book/book.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { ScannerModule } from '../scanner/scanner.module';
import { UserModule } from '../user/user.module';
import { UserPreferencesModule } from '../user-preferences/user-preferences.module';
import { OpdsAuthGuard } from './opds-auth.guard';
import { OpdsBookService } from './opds-book.service';
import { OpdsCollectionRepository } from './opds-collection.repository';
import { OpdsController } from './opds.controller';
import { OpdsEnabledGuard } from './opds-enabled.guard';
import { OpdsModule } from './opds.module';
import { OpdsService } from './opds.service';
import { OpdsUserController } from './opds-user.controller';
import { OpdsUserService } from './opds-user.service';

describe('OpdsModule', () => {
  it('registers expected module wiring', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, OpdsModule)).toEqual([
      AppSettingsModule,
      BookModule,
      BookCoverStoreModule,
      UserModule,
      UserPreferencesModule,
      CommonModule,
      ScannerModule,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, OpdsModule)).toEqual([OpdsController, OpdsUserController]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OpdsModule)).toEqual([
      OpdsService,
      OpdsBookService,
      OpdsCollectionRepository,
      OpdsUserService,
      OpdsAuthGuard,
      OpdsEnabledGuard,
    ]);
  });
});
