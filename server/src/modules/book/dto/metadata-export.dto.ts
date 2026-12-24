import { Type } from 'class-transformer';
import { IsArray, IsIn, IsObject, IsOptional, ValidateIf, ValidateNested } from 'class-validator';
import type { BookListingRef, SortSpec } from '@bookorbit/types';
import { BOOK_LISTING_REF_TYPE, BookListingRefDto } from './book-listing-ref.dto';
import { BulkSelectionDto } from './bulk-selection.dto';
import { MetadataExportOptionsDto } from './metadata-export-options.dto';

export const METADATA_EXPORT_FORMATS = ['csv', 'json'] as const;
export type MetadataExportFormat = (typeof METADATA_EXPORT_FORMATS)[number];

export const METADATA_EXPORT_VIEW_TYPES = ['library', 'collection', 'smartScope', 'genre', 'tag', 'statistics'] as const;
export type MetadataExportViewType = (typeof METADATA_EXPORT_VIEW_TYPES)[number];

export class MetadataExportDto extends BulkSelectionDto {
  @IsIn(METADATA_EXPORT_FORMATS)
  format!: MetadataExportFormat;

  @IsOptional()
  @ValidateNested()
  @Type(() => MetadataExportOptionsDto)
  options?: MetadataExportOptionsDto;

  @IsOptional()
  @IsIn(METADATA_EXPORT_VIEW_TYPES)
  viewType?: MetadataExportViewType;

  @IsOptional()
  @IsArray()
  @IsObject({ each: true })
  sort?: SortSpec[];

  /**
   * The page the export was asked from, when it is not a library. With `query`, the export covers
   * that page's books instead of every book the reader can open; with `bookIds`, it lends its order.
   * A null is refused rather than read as absent, which would widen the export.
   */
  @ValidateIf((_, value) => value !== undefined)
  @IsObject()
  @ValidateNested()
  @Type(() => BookListingRefDto, BOOK_LISTING_REF_TYPE)
  listing?: BookListingRef;
}
