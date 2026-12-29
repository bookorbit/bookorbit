import { CHANNEL_LIMITS, LOCALE_DIRECTIONS, type Locale } from '@bookorbit/types';

import { serverMessages } from '../../common/i18n/server-messages';
import type { OutgoingMessage } from '../notification/channels/channel-adapter';
import { cutText } from '../notification/channels/channel-text';
import { escapeHtml, mailButton, mailHeading, mailPage, mailText } from './mail-page';

const SUBJECT_LENGTH = 200;
const COVER_ID = 'cover@bookorbit';

export interface ChannelMail {
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string; cid: string; contentDisposition: 'inline' }[];
}

const TEXTS = 'notificationChannels.mail';
/** A line break would start another header. */
const oneLine = (text: string): string => text.replace(/\p{Cc}+/gu, ' ').trim();

export function notificationMail({ message, link, locale, picture }: OutgoingMessage): ChannelMail {
  const { t } = serverMessages(locale);
  const footer = t(`${TEXTS}.footer`);
  const title = cutText(oneLine(message.title), SUBJECT_LENGTH);
  const words = [
    mailHeading(escapeHtml(message.title)),
    ...(message.lines.length > 0 ? [mailText(message.lines.map(escapeHtml).join('<br />'))] : []),
    ...(link ? [mailButton(escapeHtml(link), escapeHtml(message.linkLabel))] : []),
  ].join('\n');
  return {
    subject: title,
    text: [message.title, ...message.lines, ...(link ? ['', `${message.linkLabel}: ${link}`] : []), '', '-- ', footer].join('\n'),
    html: mailPage({
      lang: locale,
      direction: LOCALE_DIRECTIONS[locale],
      title: escapeHtml(title),
      content: picture ? besideCover(words, LOCALE_DIRECTIONS[locale]) : words,
      footer: escapeHtml(footer),
    }),
    ...(picture
      ? {
          attachments: [
            {
              filename: picture.fileName,
              content: picture.bytes,
              contentType: picture.contentType,
              cid: COVER_ID,
              contentDisposition: 'inline' as const,
            },
          ],
        }
      : {}),
  };
}

/** Says nothing but what it is for: it can reach somebody who never heard of this server. */
export function codeMail(code: string, locale: Locale): ChannelMail {
  const { t } = serverMessages(locale);
  const subject = t(`${TEXTS}.codeSubject`, { code });
  const text = `${t(`${TEXTS}.codeText`)} ${t(`${TEXTS}.codeValid`, { minutes: CHANNEL_LIMITS.codeMinutes })}`;
  const footer = t(`${TEXTS}.codeFooter`);
  return {
    subject,
    text: [text, '', code, '', footer].join('\n'),
    html: mailPage({
      lang: locale,
      direction: LOCALE_DIRECTIONS[locale],
      title: escapeHtml(subject),
      content: `${mailText(escapeHtml(text))}
              <p dir="ltr" style="margin:0 0 8px;font-size:32px;font-weight:600;letter-spacing:6px;color:#18181b;">${code}</p>`,
      footer: escapeHtml(footer),
    }),
  };
}

function besideCover(words: string, direction: 'ltr' | 'rtl'): string {
  const gap = direction === 'rtl' ? 'padding-left' : 'padding-right';
  return `<table cellpadding="0" cellspacing="0" width="100%"><tr>
                <td width="96" valign="top" style="${gap}:20px;"><img src="cid:${COVER_ID}" width="96" alt="" style="display:block;width:96px;height:auto;border-radius:4px;" /></td>
                <td valign="top">${words}</td>
              </tr></table>`;
}
