import { Module } from '@nestjs/common';

import { PositionConverterModule } from '../position-converter/position-converter.module';
import { ReadAloudAlignmentRepository } from './read-aloud-alignment.repository';
import { ReadAloudAlignmentService } from './read-aloud-alignment.service';

@Module({
  imports: [PositionConverterModule],
  providers: [ReadAloudAlignmentRepository, ReadAloudAlignmentService],
  exports: [ReadAloudAlignmentService],
})
export class ReadAloudAlignmentModule {}
