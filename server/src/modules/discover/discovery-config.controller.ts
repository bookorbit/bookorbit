import { Body, Controller, Get, Put } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, ValidateNested } from 'class-validator';
import { AUDIBLE_DOMAINS, Permission, type AudibleDomain, type DiscoveryConfig } from '@bookorbit/types';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { AppSettingsService } from '../app-settings/app-settings.service';

class AudibleDiscoveryDto {
  @IsBoolean() enabled!: boolean;
  @IsIn(AUDIBLE_DOMAINS) domain!: AudibleDomain;
}

class GoodreadsDiscoveryDto {
  @IsBoolean() enabled!: boolean;
}

class DiscoveryConfigDto implements DiscoveryConfig {
  @IsBoolean() enabled!: boolean;
  @IsBoolean() book!: boolean;
  @IsBoolean() dashboard!: boolean;

  @IsDefined()
  @ValidateNested()
  @Type(() => AudibleDiscoveryDto)
  audible!: AudibleDiscoveryDto;

  @IsDefined()
  @ValidateNested()
  @Type(() => GoodreadsDiscoveryDto)
  goodreads!: GoodreadsDiscoveryDto;
}

@Controller('discover/config')
@RequirePermission(Permission.ManageMetadataConfig)
export class DiscoveryConfigController {
  constructor(private readonly settings: AppSettingsService) {}

  @Get()
  getConfig() {
    return this.settings.getDiscoveryConfig();
  }

  @Put()
  updateConfig(@Body() config: DiscoveryConfigDto) {
    return this.settings.setDiscoveryConfig(config);
  }
}
