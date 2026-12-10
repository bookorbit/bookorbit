import { IsIn, IsOptional } from 'class-validator';

import { CoverMediumQueryDto } from '../../cover/dto/cover-medium-query.dto';

export class ReExtractCoverQueryDto extends CoverMediumQueryDto {
  @IsOptional()
  @IsIn(['true', 'false'])
  replaceCustom?: 'true' | 'false';
}
