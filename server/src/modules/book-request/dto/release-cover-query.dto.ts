import { IsIn, IsOptional } from 'class-validator';

import { RELEASE_COVER_SIZES, type ReleaseCoverSize } from '../indexers/indexer-adapter';
import { InspectBookRequestReleaseDto } from './inspect-book-request-release.dto';

export class ReleaseCoverQueryDto extends InspectBookRequestReleaseDto {
  /** Omitted by clients older than the full-size cover, which then get the thumbnail as before. */
  @IsOptional()
  @IsIn(RELEASE_COVER_SIZES)
  size?: ReleaseCoverSize;
}
