import { Global, Module } from '@nestjs/common';

import { BookChangesService } from './book-changes.service';

@Global()
@Module({
  providers: [BookChangesService],
  exports: [BookChangesService],
})
export class BookChangesModule {}
