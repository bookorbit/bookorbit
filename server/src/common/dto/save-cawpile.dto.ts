import { applyDecorators } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, Max, Min, ValidateNested } from 'class-validator';
import {
  CAWPILE_SCORE_MAX,
  CAWPILE_SCORE_MIN,
  CAWPILE_VARIANTS,
  type CawpileScores,
  type CawpileVariant,
  type SaveCawpileRequest,
} from '@bookorbit/types';

const Score = () => applyDecorators(IsInt(), Min(CAWPILE_SCORE_MIN), Max(CAWPILE_SCORE_MAX));

/** Exactly the seven slots: a missing one fails here, an extra key fails the global whitelist. */
export class CawpileScoresDto implements CawpileScores {
  @Score() c!: number;
  @Score() a!: number;
  @Score() w!: number;
  @Score() p!: number;
  @Score() i!: number;
  @Score() l!: number;
  @Score() e!: number;
}

export class SaveCawpileDto implements SaveCawpileRequest {
  @IsIn(CAWPILE_VARIANTS)
  variant!: CawpileVariant;

  @IsObject()
  @ValidateNested()
  @Type(() => CawpileScoresDto)
  scores!: CawpileScoresDto;
}
