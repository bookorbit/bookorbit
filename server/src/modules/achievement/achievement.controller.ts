import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Permission } from '@bookorbit/types';
import type { AchievementCatalogueResponse, AchievementCelebrationClaim, AchievementHintsResponse, Locale } from '@bookorbit/types';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { ForbidPermission } from '../../common/decorators/forbid-permission.decorator';
import { RequestLocale } from '../../common/decorators/request-locale.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { RequireAppAttest } from '../app-attest/app-attest.guard';
import { AchievementService } from './achievement.service';
import { AchievementBackfillService, type BackfillResult } from './achievement-backfill.service';
import { AchievementHintsService } from './achievement-hints.service';
import { ResetAchievementsDto } from './dto/reset-achievements.dto';

@Controller('achievements')
@UseGuards(JwtAuthGuard)
export class AchievementController {
  constructor(
    private readonly service: AchievementService,
    private readonly backfillService: AchievementBackfillService,
    private readonly hintsService: AchievementHintsService,
  ) {}

  @Get()
  @Header('Vary', 'Accept-Language')
  async getCatalogue(@CurrentUser() user: RequestUser, @RequestLocale() locale: Locale): Promise<AchievementCatalogueResponse> {
    return this.service.getCatalogue(user, locale);
  }

  @Get('hints')
  async getHints(@CurrentUser() user: RequestUser): Promise<AchievementHintsResponse> {
    return this.hintsService.getHints(user);
  }

  @Post('celebrations/claim')
  @RequireAppAttest()
  @Header('Vary', 'Accept-Language')
  async claimCelebration(@CurrentUser() user: RequestUser, @RequestLocale() locale: Locale): Promise<AchievementCelebrationClaim | null> {
    return this.service.claimCelebration(user, locale);
  }

  @Post('celebrations/:claimId/acknowledge')
  @RequireAppAttest()
  @HttpCode(HttpStatus.NO_CONTENT)
  async acknowledgeCelebration(@CurrentUser() user: RequestUser, @Param('claimId', new ParseUUIDPipe()) claimId: string): Promise<void> {
    await this.service.acknowledgeCelebration(user, claimId);
  }

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @InteractiveOnly()
  @ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot reset achievements')
  @Header('Vary', 'Accept-Language')
  async reset(
    @CurrentUser() user: RequestUser,
    @Body() dto: ResetAchievementsDto,
    @RequestLocale() locale: Locale,
  ): Promise<AchievementCatalogueResponse> {
    return this.service.resetAchievements(user, dto.countFrom, locale);
  }

  @Post('admin/backfill')
  async backfill(@CurrentUser() user: RequestUser): Promise<BackfillResult> {
    return this.backfillService.runBackfill(user);
  }
}
