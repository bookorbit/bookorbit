import { type TypeOptions } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

import { BOOK_LISTING_KINDS, STATISTICS_LENS_MAX_LENGTH, type BookListingKind } from '@bookorbit/types';

/** Also stands in for a kind nobody lists, which `kind` then rejects. */
export class BookListingRefDto {
  @IsIn(BOOK_LISTING_KINDS)
  kind!: BookListingKind;
}

export class EntityListingRefDto extends BookListingRefDto {
  @IsInt()
  @Min(1)
  id!: number;
}

export class TaxonomyListingRefDto extends EntityListingRefDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  libraryId?: number;
}

export class StatisticsListingRefDto extends BookListingRefDto {
  @IsString()
  @MaxLength(STATISTICS_LENS_MAX_LENGTH)
  lens!: string;

  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  @Min(1, { each: true })
  libraryIds?: number[];
}

/** Validates each kind against its own fields, so one that does not apply is refused rather than ignored. */
export const BOOK_LISTING_REF_TYPE = {
  keepDiscriminatorProperty: true,
  discriminator: {
    property: 'kind',
    subTypes: [
      { name: 'smartScope', value: EntityListingRefDto },
      { name: 'collection', value: EntityListingRefDto },
      { name: 'genre', value: TaxonomyListingRefDto },
      { name: 'tag', value: TaxonomyListingRefDto },
      { name: 'statistics', value: StatisticsListingRefDto },
    ] satisfies { name: BookListingKind; value: typeof BookListingRefDto }[],
  },
} satisfies TypeOptions;
