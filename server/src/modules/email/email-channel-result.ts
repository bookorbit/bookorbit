import type { ChannelErrorCode } from '@bookorbit/types';

import type { SendResult } from '../notification/channels/channel-adapter';

interface SmtpError {
  code?: string;
  /** What the mail server was asked when it said no. */
  command?: string;
  responseCode?: number;
  message?: string;
}

const NO_ANSWER: Record<string, ChannelErrorCode> = { EDNS: 'name_not_found', ETLS: 'tls', ETIMEDOUT: 'timed_out', EABORT: 'timed_out' };

const SERVICE_CLOSING = 421;
const TOO_LARGE = 552;

/**
 * What a failed mail means. `handedOver`: the mail server had all of it, so without an answer nobody
 * knows whether it went out, and a second try could bring it twice.
 */
export function emailSendResult(error: unknown, handedOver: boolean): SendResult {
  const { code = '', command = '', responseCode: status, message = '' } = error as SmtpError;
  if (status === undefined) {
    // It keeps no code of its own for a certificate it does not trust.
    const reason = NO_ANSWER[code] ?? (/certificate|ssl/i.test(message) ? 'tls' : 'unreachable');
    return { kind: 'retry', code: reason, ...(handedOver ? { mayHaveArrived: true } : {}) };
  }
  if (code === 'EAUTH') return { kind: 'retry', code: 'unauthorized', status };
  const isFinal = status >= 500;
  if (command === 'RCPT TO' && status !== SERVICE_CLOSING) {
    return isFinal ? { kind: 'rejected', code: 'recipient_refused', status } : { kind: 'later', code: 'recipient_refused', status };
  }
  if (!isFinal) return { kind: 'retry', code: 'server_error', status };
  if (status === TOO_LARGE) return { kind: 'rejected', code: 'too_large', status };
  // The sender is a setting of the mail server, so the next message would be refused as well.
  if (command === 'MAIL FROM') return { kind: 'retry', code: 'forbidden', status };
  return command === 'DATA' ? { kind: 'rejected', code: 'bad_request', status } : { kind: 'retry', code: 'server_error', status };
}
