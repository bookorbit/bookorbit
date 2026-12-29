import { Controller, Get } from '@nestjs/common';
import { Permission, type ChannelMailServers } from '@bookorbit/types';

import { InteractiveOnly } from '../../common/decorators/api-key-policy.decorator';
import { RequirePermission } from '../../common/decorators/require-permission.decorator';
import { EmailChannelAdapter } from './email-channel.adapter';

/** What the form of a shared email channel offers. The rest of notification channels knows no mail servers. */
@Controller('notification-channels/shared/mail-servers')
@RequirePermission(Permission.ManageAppSettings)
@InteractiveOnly()
export class EmailChannelController {
  constructor(private readonly channel: EmailChannelAdapter) {}

  @Get()
  list(): Promise<ChannelMailServers> {
    return this.channel.listMailServers();
  }
}
