import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsNotEmpty, IsObject, IsString, Matches, MaxLength, Min, ValidateNested } from 'class-validator';
import {
  CHANNEL_LIMITS,
  DEVICE_AUTH_PATTERN,
  DEVICE_P256DH_PATTERN,
  DEVICE_SERVER_KEY_PATTERN,
  type ForgetDeviceRequest,
  type SaveDeviceRequest,
} from '@bookorbit/types';

import { MayBeLeftOut, PersonalChannelEventsDto } from './channel-parts.dto';

class DeviceKeysDto {
  @Matches(DEVICE_P256DH_PATTERN)
  p256dh: string;

  @Matches(DEVICE_AUTH_PATTERN)
  auth: string;
}

export class ForgetDeviceDto implements ForgetDeviceRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(CHANNEL_LIMITS.urlLength)
  endpoint: string;
}

export class SaveDeviceDto extends ForgetDeviceDto implements SaveDeviceRequest {
  @IsObject()
  @ValidateNested()
  @Type(() => DeviceKeysDto)
  keys: DeviceKeysDto;

  @Matches(DEVICE_SERVER_KEY_PATTERN)
  serverKey: string;

  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  channelId?: number;

  @MayBeLeftOut()
  @IsObject()
  @ValidateNested()
  @Type(() => PersonalChannelEventsDto)
  events?: PersonalChannelEventsDto;

  @MayBeLeftOut()
  @IsBoolean()
  installed?: boolean;

  @MayBeLeftOut()
  @IsBoolean()
  mobile?: boolean;
}
