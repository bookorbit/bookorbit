import { IsInt, IsString, MaxLength, Min } from 'class-validator';
import { CHANNEL_LIMITS, type TelegramChatsRequest } from '@bookorbit/types';

import { MayBeLeftOut } from './channel-parts.dto';

export class TelegramChatsDto implements TelegramChatsRequest {
  @MayBeLeftOut()
  @IsInt()
  @Min(1)
  channelId?: number;

  @MayBeLeftOut()
  @IsString()
  @MaxLength(CHANNEL_LIMITS.tokenLength)
  token?: string;
}
