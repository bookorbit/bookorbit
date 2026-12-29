import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsString, MaxLength, Min, ValidateNested } from 'class-validator';
import {
  CHANNEL_LIMITS,
  CHANNEL_SERVICES,
  SUPPORTED_LOCALES,
  type ChannelReaderConfig,
  type ChannelService,
  type CreateSharedChannelRequest,
  type Locale,
  type TestSharedChannelRequest,
  type UpdateSharedChannelRequest,
} from '@bookorbit/types';

import { ChannelDestinationDto, MayBeLeftOut, SharedChannelEventsDto, trim } from './channel-parts.dto';

export class ChannelReaderConfigDto implements ChannelReaderConfig {
  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  server?: string;
}

class ChannelSettingsDto extends ChannelDestinationDto {
  @MayBeLeftOut()
  @IsBoolean()
  hideDetails?: boolean;

  @MayBeLeftOut()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;

  @MayBeLeftOut()
  @IsIn(['active', 'off'])
  status?: 'active' | 'off';

  @MayBeLeftOut()
  @IsBoolean()
  openToReaders?: boolean;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => ChannelReaderConfigDto)
  readerConfig?: ChannelReaderConfigDto;
}

export class CreateSharedChannelDto extends ChannelSettingsDto implements CreateSharedChannelRequest {
  @IsIn(CHANNEL_SERVICES)
  service: ChannelService;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.nameLength)
  name: string;

  @IsObject()
  @ValidateNested()
  @Type(() => SharedChannelEventsDto)
  events: SharedChannelEventsDto;
}

export class UpdateSharedChannelDto extends ChannelSettingsDto implements UpdateSharedChannelRequest {
  @MayBeLeftOut()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.nameLength)
  name?: string;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => SharedChannelEventsDto)
  events?: SharedChannelEventsDto;
}

export class TestSharedChannelDto extends ChannelDestinationDto implements TestSharedChannelRequest {
  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  channelId?: number;

  @IsIn(CHANNEL_SERVICES)
  service: ChannelService;

  @MayBeLeftOut()
  @IsIn(SUPPORTED_LOCALES)
  locale?: Locale;
}
