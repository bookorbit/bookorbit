import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Max,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

import {
  ALL_ENTITY_TYPES,
  NAME_FILTERS,
  NAME_SORTS,
  NAMES_MAX_GROUP_SIZE,
  NAMES_MAX_MERGE_GROUPS,
  NAMES_MAX_PAGE_SIZE,
  NAMES_MAX_SPLIT,
  NAMES_MAX_SPLITS,
  type EntityType,
  type NameFilter,
  type NameId,
  type NameSort,
} from '@bookorbit/types';

const MAX_NAME = 500;
const MAX_SEARCH = 200;
const MAX_PICKED = 5000;
/** A preview covers a whole checklist at once, where the change itself is sent in parts. */
const MAX_PREVIEW_GROUPS = 200;
/** One undo per part of a long change. */
const MAX_UNDOS = 100;

/** A stored name goes by its number, a publisher or a language by its text. */
@ValidatorConstraint({ name: 'nameId' })
class IsNameId implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value === 'number') return Number.isInteger(value) && value > 0 && value <= 2_147_483_647;
    return typeof value === 'string' && value !== '' && value.length <= MAX_NAME;
  }

  defaultMessage(): string {
    return '$property must be a name id';
  }
}

const toNumber = ({ value }: { value: unknown }) => (value === undefined ? undefined : Number(value));

export class PageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH)
  search?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Transform(toNumber)
  page = 1;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(NAMES_MAX_PAGE_SIZE)
  @Transform(toNumber)
  pageSize = 50;
}

export class ListNamesDto extends PageQueryDto {
  @IsOptional()
  @IsIn(NAME_FILTERS)
  filter: NameFilter = 'all';

  @IsOptional()
  @IsIn(NAME_SORTS)
  sort: NameSort = 'name';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order: 'asc' | 'desc' = 'asc';
}

export class SearchNamesDto {
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH)
  search?: string;
}

export class NameDetailDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  id!: string;
}

export class MergeGroupDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_GROUP_SIZE)
  @Validate(IsNameId, { each: true })
  ids!: NameId[];

  @Validate(IsNameId)
  keepId!: NameId;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  finalName?: string;
}

export class PreviewMergeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PREVIEW_GROUPS)
  @ValidateNested({ each: true })
  @Type(() => MergeGroupDto)
  groups!: MergeGroupDto[];
}

export class MergeNamesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_MERGE_GROUPS)
  @ValidateNested({ each: true })
  @Type(() => MergeGroupDto)
  groups!: MergeGroupDto[];

  @IsOptional()
  @IsBoolean()
  updateFiles?: boolean;

  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

export class RenameNameDto {
  @Validate(IsNameId)
  id!: NameId;

  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  name!: string;

  @IsOptional()
  @IsBoolean()
  updateFiles?: boolean;
}

export class UndoNamesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_UNDOS)
  @IsUUID(undefined, { each: true })
  ids!: string[];
}

export class SetSortNameDto {
  @IsInt()
  @Min(1)
  id!: number;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_NAME)
  sortName?: string | null;
}

export class SplitGroupDto {
  @IsInt()
  @Min(1)
  id!: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_SPLIT)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_NAME, { each: true })
  names!: string[];
}

export class PreviewSplitDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PREVIEW_GROUPS)
  @ValidateNested({ each: true })
  @Type(() => SplitGroupDto)
  splits!: SplitGroupDto[];
}

export class SplitNamesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_SPLITS)
  @ValidateNested({ each: true })
  @Type(() => SplitGroupDto)
  splits!: SplitGroupDto[];

  @IsOptional()
  @IsBoolean()
  updateFiles?: boolean;

  @IsOptional()
  @IsBoolean()
  remember?: boolean;
}

class NameMatchDto {
  @IsIn(NAME_FILTERS)
  filter!: NameFilter;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_SEARCH)
  search?: string;
}

export class SelectNamesDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PICKED)
  @Validate(IsNameId, { each: true })
  ids?: NameId[];

  @IsOptional()
  @ValidateNested()
  @Type(() => NameMatchDto)
  match?: NameMatchDto;
}

export class DeleteNamesDto extends SelectNamesDto {
  @IsOptional()
  @IsBoolean()
  updateFiles?: boolean;

  @IsOptional()
  @IsBoolean()
  block?: boolean;
}

export class NamePairDto {
  @Validate(IsNameId)
  a!: NameId;

  @Validate(IsNameId)
  b!: NameId;
}

export class KeepApartDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_PAGE_SIZE)
  @ValidateNested({ each: true })
  @Type(() => NamePairDto)
  pairs!: NamePairDto[];
}

export class NameRuleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_NAME)
  from!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(NAMES_MAX_SPLIT)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_NAME, { each: true })
  to!: string[];
}

export class CreateNameRuleDto extends NameRuleDto {
  @IsIn(ALL_ENTITY_TYPES)
  kind!: EntityType;

  /** Since when it was remembered, for one that was forgotten and is put back. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  createdAt?: Date;
}

export class RememberMergesDto {
  @IsBoolean()
  on!: boolean;
}

export class BlockedGenreDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;
}
