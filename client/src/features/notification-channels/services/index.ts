import type { ChannelService } from '@bookorbit/types'

import { appriseService, appriseSharing } from './apprise'
import AppriseForm from './AppriseForm.vue'
import AppriseReaderForm from './AppriseReaderForm.vue'
import type { ChannelServiceDefinition } from './channel-service'
import { discordService } from './discord'
import DiscordForm from './DiscordForm.vue'
import { emailService, emailSharing } from './email'
import EmailConfirm from './EmailConfirm.vue'
import EmailForm from './EmailForm.vue'
import EmailReaderForm from './EmailReaderForm.vue'
import { ntfyService } from './ntfy'
import { ntfySharing } from './ntfy-sharing'
import NtfyForm from './NtfyForm.vue'
import NtfyReaderConfigForm from './NtfyReaderConfigForm.vue'
import NtfyReaderForm from './NtfyReaderForm.vue'
import { pushoverService, pushoverSharing } from './pushover'
import PushoverForm from './PushoverForm.vue'
import PushoverReaderForm from './PushoverReaderForm.vue'
import { telegramService, telegramSharing } from './telegram'
import TelegramConfirm from './TelegramConfirm.vue'
import TelegramForm from './TelegramForm.vue'
import TelegramReaderForm from './TelegramReaderForm.vue'
import { webPushService } from './web-push'
import WebPushForm from './WebPushForm.vue'
import { webhookService } from './webhook'
import WebhookBody from './WebhookBody.vue'
import WebhookForm from './WebhookForm.vue'

/**
 * The services this version has a form for, in the order the picker shows them. A new one is a form
 * and an entry here, and with `sharing` readers can use a channel an admin opened to them.
 */
export const CHANNEL_SERVICE_DEFINITIONS: Partial<Record<ChannelService, ChannelServiceDefinition>> = {
  ntfy: {
    ...ntfyService,
    form: NtfyForm,
    sharing: { ...ntfySharing, reader: { ...ntfySharing.reader, form: NtfyReaderForm }, configForm: NtfyReaderConfigForm },
  },
  telegram: {
    ...telegramService,
    form: TelegramForm,
    sharing: { ...telegramSharing, reader: { ...telegramSharing.reader, form: TelegramReaderForm }, confirm: TelegramConfirm },
  },
  discord: { ...discordService, form: DiscordForm },
  pushover: {
    ...pushoverService,
    form: PushoverForm,
    sharing: { ...pushoverSharing, reader: { ...pushoverSharing.reader, form: PushoverReaderForm } },
  },
  email: {
    ...emailService,
    form: EmailForm,
    sharing: { ...emailSharing, reader: { ...emailSharing.reader, form: EmailReaderForm }, confirm: EmailConfirm },
  },
  apprise: {
    ...appriseService,
    form: AppriseForm,
    sharing: { ...appriseSharing, reader: { ...appriseSharing.reader, form: AppriseReaderForm } },
  },
  webhook: { ...webhookService, form: WebhookForm, body: WebhookBody },
  web_push: { ...webPushService, form: WebPushForm },
}

export function serviceDefinition(service: ChannelService): ChannelServiceDefinition | undefined {
  return CHANNEL_SERVICE_DEFINITIONS[service]
}

/** What can be added: the server sends to it, and this version has a form for it. */
export function offeredServices(services: readonly ChannelService[]): ChannelService[] {
  return (Object.keys(CHANNEL_SERVICE_DEFINITIONS) as ChannelService[]).filter(
    (service) => services.includes(service) && !serviceDefinition(service)?.setUpInBrowser,
  )
}

export * from './channel-service'
