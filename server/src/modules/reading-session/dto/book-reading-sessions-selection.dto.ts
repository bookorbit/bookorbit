import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDateString, IsInt, Max, Min } from 'class-validator';

const MAX_SESSIONS_PER_REQUEST = 500;
const MAX_ID = 2_147_483_647;

export class DeleteBookReadingSessionsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SESSIONS_PER_REQUEST)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(MAX_ID, { each: true })
  sessionIds!: number[];
}

export class MoveBookReadingSessionsDto extends DeleteBookReadingSessionsDto {
  /** The new start of the earliest of them; the others keep their distance to it. */
  @IsDateString()
  startedAt!: string;
}
