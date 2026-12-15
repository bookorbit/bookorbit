import { Controller, Get } from '@nestjs/common';
import { HealthCheck, HealthCheckService } from '@nestjs/terminus';
import { Permission } from '@bookorbit/types';

import { Public } from '../../common/decorators/public.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { HEALTH_ROUTE } from './health.constants';
import { HealthService } from './health.service';

@Controller(HEALTH_ROUTE)
export class HealthController {
  constructor(
    private readonly healthCheckService: HealthCheckService,
    private readonly healthService: HealthService,
  ) {}

  @Get()
  @Public()
  @HealthCheck()
  check() {
    return this.healthCheckService.check([() => this.healthService.checkDatabase()]);
  }

  @Get('collation-mismatch')
  @RequirePermission(Permission.ManageAppSettings)
  hasCollationMismatch(): Promise<boolean> {
    return this.healthService.hasCollationMismatch();
  }
}
