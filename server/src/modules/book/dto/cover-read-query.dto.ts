import { CONCRETE_BOOK_MEDIA_KINDS, type ConcreteBookMediaKind } from '@bookorbit/types';
import { IsIn, IsOptional } from 'class-validator';
import { CoverReadQueryDto } from '../../cover/dto/cover-medium-query.dto';

export { CoverImageQueryDto } from '../../cover/dto/cover-medium-query.dto';

export class ThumbnailQueryDto extends CoverReadQueryDto {
  @IsOptional()
  @IsIn(CONCRETE_BOOK_MEDIA_KINDS)
  preferredMediaKind?: ConcreteBookMediaKind;
}
