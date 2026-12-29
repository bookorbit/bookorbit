import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import {
  DEFAULT_LOCALE,
  channelMessage,
  channelMessagePath,
  hideChannelDetails,
  type ChannelFacts,
  type ChannelMessageEvent,
  type Locale,
} from '@bookorbit/types';

import { serverMessages } from '../../../common/i18n/server-messages';
import { appConfig } from '../../../config/config';
import type { OutgoingMessage } from './channel-adapter';
import { ChannelCovers } from './channel-covers.service';

export interface MessageContent {
  id: string;
  event: ChannelMessageEvent;
  facts: readonly ChannelFacts[];
  count: number;
  createdAt: Date;
  recipient: string | null;
}

export interface MessageStyle {
  locale: Locale | null;
  hideDetails: boolean;
  withPicture: boolean;
}

/** Words a message for the moment it is sent. What waits and what is logged are facts only. */
@Injectable()
export class ChannelOutgoing {
  /** The address links start with, or null when this server only knows itself as localhost. */
  readonly linkBase: string | null;

  constructor(
    @Inject(appConfig.KEY) app: ConfigType<typeof appConfig>,
    private readonly covers: ChannelCovers,
  ) {
    this.linkBase = linkBaseOf(app.appUrl);
  }

  async compose({ id, event, facts, count, createdAt, recipient }: MessageContent, style: MessageStyle): Promise<OutgoingMessage> {
    // Again, and not only before it was stored: the setting may have been switched on while it waited.
    const shown = style.hideDetails ? facts.map(hideChannelDetails) : [...facts];
    const locale = style.locale ?? DEFAULT_LOCALE;
    return {
      id,
      event,
      facts: shown,
      message: channelMessage({ event, facts: shown, count, hideDetails: style.hideDetails }, serverMessages(locale)),
      locale,
      link: this.linkBase === null ? null : `${this.linkBase}${channelMessagePath(event, shown)}`,
      createdAt,
      picture: style.withPicture ? await this.covers.find(shown[0]?.cover) : null,
      recipient,
    };
  }
}

export function linkBaseOf(appUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(appUrl);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const thisMachine = host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127\./.test(host);
  return thisMachine ? null : `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}
