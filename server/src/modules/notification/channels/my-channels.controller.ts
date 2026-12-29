import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Put } from '@nestjs/common';
import { Permission } from '@bookorbit/types';

import { InteractiveOnly } from '../../../common/decorators/api-key-policy.decorator';
import { ClientLabel } from '../../../common/decorators/client-label.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ForbidPermission } from '../../../common/decorators/forbid-permission.decorator';
import { RequirePermission } from '../../../common/decorators/require-permission.decorator';
import type { RequestUser } from '../../../common/types/request-user';
import { ChannelConfirmations } from './channel-confirmations.service';
import { DeviceAlerts } from './device-alerts.service';
import { ForgetDeviceDto, SaveDeviceDto } from './dto/device.dto';
import { ConfirmMyChannelDto, CreateMyChannelDto, TestMyChannelDto, UpdateMyChannelDto } from './dto/my-channel.dto';
import { TelegramChatsDto } from './dto/telegram.dto';
import { MyChannelsService } from './my-channels.service';
import { TelegramChatsService } from './telegram-chats.service';

/** The channels of whoever is signed in. A session only, for the same reason as the shared ones. */
@Controller('notification-channels/mine')
@RequirePermission(Permission.NotificationAccess)
@ForbidPermission(Permission.DemoRestricted, 'Demo-restricted account cannot send notifications outside the app')
@InteractiveOnly()
export class MyChannelsController {
  constructor(
    private readonly service: MyChannelsService,
    private readonly confirmations: ChannelConfirmations,
    private readonly telegram: TelegramChatsService,
    private readonly devices: DeviceAlerts,
  ) {}

  @Get()
  list(@CurrentUser() user: RequestUser) {
    return this.service.list(user);
  }

  @Post()
  create(@Body() dto: CreateMyChannelDto, @CurrentUser() user: RequestUser) {
    return this.service.create(dto, user);
  }

  @Post('test')
  @HttpCode(HttpStatus.OK)
  test(@Body() dto: TestMyChannelDto, @CurrentUser() user: RequestUser) {
    return this.service.test(dto, user);
  }

  /** The chats of a bot of one's own. Those of a shared one are nobody's to see. */
  @Post('telegram/chats')
  @HttpCode(HttpStatus.OK)
  listTelegramChats(@Body() dto: TelegramChatsDto, @CurrentUser() user: RequestUser) {
    return this.telegram.list(dto, user.id, user);
  }

  @Get('device-key')
  findDeviceKey(@CurrentUser() user: RequestUser) {
    return this.devices.findKey(user);
  }

  @Put('device')
  saveDevice(@Body() dto: SaveDeviceDto, @ClientLabel() label: string | null, @CurrentUser() user: RequestUser) {
    return this.devices.save(dto, label, user);
  }

  /** The address is in the body, since what is in the path ends up in logs. */
  @Delete('device')
  @HttpCode(HttpStatus.NO_CONTENT)
  async forgetDevice(@Body() dto: ForgetDeviceDto, @CurrentUser() user: RequestUser): Promise<void> {
    await this.devices.forget(dto.endpoint, user);
  }

  @Post(':id/telegram-link')
  createTelegramLink(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.telegram.createLink(id, user);
  }

  @Post(':id/telegram-link/check')
  @HttpCode(HttpStatus.OK)
  checkTelegramLink(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.telegram.checkLink(id, user);
  }

  @Post(':id/code')
  sendCode(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser) {
    return this.confirmations.sendCode(id, user);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  confirm(@Param('id', ParseIntPipe) id: number, @Body() dto: ConfirmMyChannelDto, @CurrentUser() user: RequestUser) {
    return this.confirmations.confirm(id, dto.code, user);
  }

  @Patch(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateMyChannelDto, @CurrentUser() user: RequestUser) {
    return this.service.update(id, dto, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async delete(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: RequestUser): Promise<void> {
    await this.service.delete(id, user);
  }
}
