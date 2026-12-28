import { Module } from '@nestjs/common';

import { AuthorsModule } from '../authors/authors.module';
import { BookCoverStoreModule } from '../book-cover-store/book-cover-store.module';
import { FileWriteModule } from '../file-write/file-write.module';
import { LibraryModule } from '../library/library.module';
import { NameRulesModule } from '../name-rules/name-rules.module';
import { UserPreferencesModule } from '../user-preferences/user-preferences.module';
import { MetadataScoreModule } from '../metadata-score/metadata-score.module';
import { EntityManagerController } from './entity-manager.controller';
import { EntityManagerRepository } from './entity-manager.repository';
import { EntityManagerService } from './entity-manager.service';
import { DuplicateComputeService } from './duplicate-compute.service';
import { NameChangesService } from './names/name-changes.service';
import { NameIndexService } from './names/name-index.service';
import { NameUndoRepository } from './names/name-undo.repository';
import { NamesController } from './names/names.controller';
import { NamesRepository } from './names/names.repository';
import { NamesService } from './names/names.service';
import { AuthorStrategy } from './strategies/author.strategy';
import { GenreStrategy } from './strategies/genre.strategy';
import { LanguageStrategy } from './strategies/language.strategy';
import { NarratorStrategy } from './strategies/narrator.strategy';
import { PublisherStrategy } from './strategies/publisher.strategy';
import { SeriesStrategy } from './strategies/series.strategy';
import { TagStrategy } from './strategies/tag.strategy';

@Module({
  imports: [AuthorsModule, BookCoverStoreModule, FileWriteModule, LibraryModule, MetadataScoreModule, NameRulesModule, UserPreferencesModule],
  controllers: [EntityManagerController, NamesController],
  providers: [
    EntityManagerService,
    EntityManagerRepository,
    DuplicateComputeService,
    AuthorStrategy,
    GenreStrategy,
    TagStrategy,
    NarratorStrategy,
    PublisherStrategy,
    LanguageStrategy,
    SeriesStrategy,
    NamesRepository,
    NameUndoRepository,
    NameIndexService,
    NamesService,
    NameChangesService,
  ],
})
export class EntityManagerModule {}
