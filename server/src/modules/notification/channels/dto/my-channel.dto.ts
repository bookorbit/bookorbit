import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsString, Matches, MaxLength, Min, ValidateNested } from 'class-validator';
import {
  CHANNEL_CODE_PATTERN,
  CHANNEL_LIMITS,
  CHANNEL_SERVICES,
  type ChannelService,
  type ConfirmChannelRequest,
  type CreatePersonalChannelRequest,
  type TestPersonalChannelRequest,
  type UpdatePersonalChannelRequest,
} from '@bookorbit/types';

import { ChannelDestinationDto, MayBeLeftOut, PersonalChannelEventsDto, trim } from './channel-parts.dto';

class MyChannelSettingsDto extends ChannelDestinationDto {
  @MayBeLeftOut()
  @IsBoolean()
  hideDetails?: boolean;

  @MayBeLeftOut()
  @IsIn(['active', 'off'])
  status?: 'active' | 'off';
}

export class CreateMyChannelDto extends MyChannelSettingsDto implements CreatePersonalChannelRequest {
  @IsIn(CHANNEL_SERVICES)
  service: ChannelService;

  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  sharedChannelId?: number;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.nameLength)
  name: string;

  @IsObject()
  @ValidateNested()
  @Type(() => PersonalChannelEventsDto)
  events: PersonalChannelEventsDto;
}

export class UpdateMyChannelDto extends MyChannelSettingsDto implements UpdatePersonalChannelRequest {
  @MayBeLeftOut()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.nameLength)
  name?: string;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalChannelEventsDto)
  events?: PersonalChannelEventsDto;
}

export class ConfirmMyChannelDto implements ConfirmChannelRequest {
  @Matches(CHANNEL_CODE_PATTERN)
  code: string;
}

export class TestMyChannelDto extends ChannelDestinationDto implements TestPersonalChannelRequest {
  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  channelId?: number;

  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  sharedChannelId?: number;

  @IsIn(CHANNEL_SERVICES)
  service: ChannelService;
}
