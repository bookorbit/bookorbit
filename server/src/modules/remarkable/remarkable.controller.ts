import { Body, Controller, Delete, Get, Patch, Post, Query } from '@nestjs/common';
import type { RemarkableTransportMode } from '@bookorbit/types';

import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { PairRemarkableDto, SendToRemarkableDto, UpdateRemarkableSettingsDto } from './dto';
import { RemarkableProgressSyncService } from './remarkable-progress-sync.service';
import { RemarkableSendService } from './remarkable-send.service';
import { RemarkableSettingsService } from './remarkable-settings.service';

function parseMode(raw?: string): RemarkableTransportMode | undefined {
  return raw === 'ssh' || raw === 'cloud' ? raw : undefined;
}

@Controller('remarkable')
export class RemarkableController {
  constructor(
    private readonly settingsService: RemarkableSettingsService,
    private readonly sendService: RemarkableSendService,
    private readonly progressSyncService: RemarkableProgressSyncService,
  ) {}

  @Get('settings')
  getSettings(@CurrentUser() user: RequestUser) {
    return this.settingsService.getSettings(user.id);
  }

  @Patch('settings')
  updateSettings(@CurrentUser() user: RequestUser, @Body() dto: UpdateRemarkableSettingsDto) {
    return this.settingsService.updateSettings(user.id, dto);
  }

  @Post('pair')
  pair(@CurrentUser() user: RequestUser, @Body() dto: PairRemarkableDto) {
    return this.settingsService.pair(user.id, dto.code);
  }

  @Delete('pair')
  disconnect(@CurrentUser() user: RequestUser) {
    return this.settingsService.disconnect(user.id);
  }

  @Post('test')
  testConnection(@CurrentUser() user: RequestUser, @Query('mode') mode?: string) {
    return this.settingsService.testConnection(user.id, parseMode(mode));
  }

  @Get('folders')
  listFolders(@CurrentUser() user: RequestUser, @Query('mode') mode?: string) {
    return this.settingsService.listFolders(user.id, parseMode(mode));
  }

  @Post('send')
  sendBook(@CurrentUser() user: RequestUser, @Body() dto: SendToRemarkableDto) {
    return this.sendService.sendBook(user, dto);
  }

  @Post('sync-progress')
  syncProgress(@CurrentUser() user: RequestUser, @Query('mode') mode?: string) {
    return this.progressSyncService.syncFromDevice(user, parseMode(mode));
  }
}
