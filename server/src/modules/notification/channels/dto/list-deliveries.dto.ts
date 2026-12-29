import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { CHANNEL_DELIVERY_FILTERS, type ChannelDeliveryFilter } from '@bookorbit/types';

export class ListDeliveriesDto {
  @IsOptional()
  @IsIn(CHANNEL_DELIVERY_FILTERS)
  filter?: ChannelDeliveryFilter = 'all';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  channelId?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 50;

  /** `nextCursor` of the page before. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  cursor?: string;
}
