import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import {
  CHANNEL_LIMITS,
  CHANNEL_PRESETS,
  CHANNEL_REQUEST_EVENTS,
  NotificationLevel,
  channelLevelCategories,
  type AppriseChannelInput,
  type ChannelEvents,
  type ChannelPreset,
  type ChannelRequestEvent,
  type DiscordChannelInput,
  type EmailChannelInput,
  type NtfyChannelInput,
  type PushoverChannelInput,
  type TelegramChannelInput,
  type WebhookChannelInput,
  type WebhookHeaderInput,
} from '@bookorbit/types';

/** More libraries than any server has, and few enough to look through for every event. */
const MAX_LIBRARIES = 1_000;
const MAX_ID_LENGTH = 32;
/** The most a column of ids holds. */
const MAX_ROW_ID = 2_147_483_647;

const CATEGORIES: Record<'shared' | 'personal', ReadonlySet<string>> = {
  shared: new Set(channelLevelCategories('shared')),
  personal: new Set(channelLevelCategories('personal')),
};
const LEVELS: ReadonlySet<unknown> = new Set(Object.values(NotificationLevel));

/** Unlike `IsOptional`, it takes no null: none of these can be emptied, and nothing behind them expects one. */
export const MayBeLeftOut = () => ValidateIf((_, value) => value !== undefined);

export const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

@ValidatorConstraint({ name: 'channelLevels' })
class ChannelLevelsConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, { constraints: [kind] }: ValidationArguments): boolean {
    const categories = CATEGORIES[kind as keyof typeof CATEGORIES];
    return isPlainObject(value) && Object.entries(value).every(([category, level]) => categories.has(category) && LEVELS.has(level));
  }

  defaultMessage(): string {
    return 'levels must map the categories of this kind of channel to off, problems or all';
  }
}

@ValidatorConstraint({ name: 'newBooks' })
class NewBooksConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === 'off' || value === 'all') return true;
    return Array.isArray(value) && value.length > 0 && value.length <= MAX_LIBRARIES && value.every((id) => Number.isSafeInteger(id) && id > 0);
  }

  defaultMessage(): string {
    return 'newBooks must be off, all, or a list of library ids';
  }
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

class ChannelEventsDto {
  @IsIn(CHANNEL_PRESETS)
  preset: ChannelPreset;

  @IsArray()
  @ArrayUnique()
  @IsIn(CHANNEL_REQUEST_EVENTS, { each: true })
  requestEvents: ChannelRequestEvent[];
}

export class SharedChannelEventsDto extends ChannelEventsDto implements ChannelEvents {
  @Validate(ChannelLevelsConstraint, ['shared'])
  levels: ChannelEvents['levels'];

  @Validate(NewBooksConstraint)
  newBooks: ChannelEvents['newBooks'];
}

export class PersonalChannelEventsDto extends ChannelEventsDto implements ChannelEvents {
  @Validate(ChannelLevelsConstraint, ['personal'])
  levels: ChannelEvents['levels'];

  /** Always the libraries its reader can see. */
  @IsIn(['off', 'all'])
  newBooks: 'off' | 'all';
}

export class WebhookHeaderDto implements WebhookHeaderInput {
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.headerNameLength)
  name: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.headerValueLength)
  value?: string;
}

export class WebhookChannelDto implements WebhookChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  url?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  signingSecret?: string;

  @MayBeLeftOut()
  @IsArray()
  @ArrayMaxSize(CHANNEL_LIMITS.headers)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WebhookHeaderDto)
  headers?: WebhookHeaderDto[];

  /** Null goes back to the standard one. */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(CHANNEL_LIMITS.bodyTemplateLength)
  bodyTemplate?: string | null;
}

export class NtfyChannelDto implements NtfyChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  server?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.topicLength)
  topic?: string;

  /** Null removes the saved one. */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  token?: string | null;
}

export class DiscordChannelDto implements DiscordChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  url?: string;
}

export class PushoverChannelDto implements PushoverChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  applicationToken?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  userKey?: string;
}

export class TelegramChannelDto implements TelegramChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  token?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(MAX_ID_LENGTH)
  chatId?: string;
}

export class EmailChannelDto implements EmailChannelInput {
  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  @Max(MAX_ROW_ID)
  mailServerId?: number;

  @MayBeLeftOut()
  @IsArray()
  @ArrayMaxSize(CHANNEL_LIMITS.emailAddresses)
  @IsString({ each: true })
  @MaxLength(CHANNEL_LIMITS.emailAddressLength, { each: true })
  addresses?: string[];

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.emailAddressLength)
  address?: string;
}

export class AppriseChannelDto implements AppriseChannelInput {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  server?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.appriseKeyLength)
  key?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.appriseTagsLength)
  tags?: string;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.userNameLength)
  username?: string;

  /** Null removes the saved one. */
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  password?: string | null;
}

export class ChannelDestinationDto {
  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => WebhookChannelDto)
  webhook?: WebhookChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => NtfyChannelDto)
  ntfy?: NtfyChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => DiscordChannelDto)
  discord?: DiscordChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => PushoverChannelDto)
  pushover?: PushoverChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => TelegramChannelDto)
  telegram?: TelegramChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => EmailChannelDto)
  email?: EmailChannelDto;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => AppriseChannelDto)
  apprise?: AppriseChannelDto;
}
