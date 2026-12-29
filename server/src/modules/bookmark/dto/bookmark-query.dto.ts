import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Min } from 'class-validator';

export const BOOKMARK_LIST_KINDS = ['page'] as const;
export type BookmarkListKind = (typeof BOOKMARK_LIST_KINDS)[number];

export class BookmarkQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  readerFileId?: number;

  /** `page` lists the PDF page bookmarks instead of the CFI ones. */
  @IsOptional()
  @IsIn(BOOKMARK_LIST_KINDS)
  kind?: BookmarkListKind;
}
