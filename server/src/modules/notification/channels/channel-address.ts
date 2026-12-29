import { CHANNEL_LIMITS } from '@bookorbit/types';

import {
  LinkLocalAddressException,
  PrivateAddressException,
  RemoteHostResolutionException,
  ensureSafeUrl,
  isLinkLocalOrMetadataAddress,
} from '../../../common/utils/ssrf.utils';
import { InvalidDestinationError, invalid, type TypedAddress } from './channel-adapter';
import { invalidDestination } from './channel-request-errors';

/**
 * An address somebody typed, as far as it can be judged without asking for it. A name that leads
 * to a refused address is only found out when it is called, and is refused then.
 */
export function parseChannelAddress(value: unknown, field: string): URL {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid(field, 'An address is needed');
  if (text.length > CHANNEL_LIMITS.urlLength) throw invalid(field, 'The address is too long');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw invalid(field, 'The address is not valid');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid(field, 'The address must start with http or https');
  // `fetch` refuses these, and the password would be in plain sight.
  if (url.username || url.password) throw invalid(field, 'The address must not hold a user name or password');
  if (isLinkLocalOrMetadataAddress(url.hostname)) {
    throw new InvalidDestinationError('ADDRESS_NOT_ALLOWED', field, 'Link-local and cloud metadata addresses are not allowed');
  }
  return url;
}

/** An address that paths are put behind, so it has to end where the server does. */
export function serverAddress(value: unknown, field: string): string {
  const url = parseChannelAddress(value, field);
  if (url.search || url.hash) throw invalid(field, 'The address of the server only');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/** Told while the form is open. Sending looks again, at the very address it connects to. */
export async function refusePrivateAddress({ url, field }: TypedAddress): Promise<void> {
  try {
    await ensureSafeUrl(url, { blockLinkLocal: true });
  } catch (error) {
    if (error instanceof PrivateAddressException || error instanceof LinkLocalAddressException) {
      throw invalidDestination('ADDRESS_NOT_PUBLIC', field, 'Only public addresses can be used here');
    }
    // It may well be there tomorrow.
    if (!(error instanceof RemoteHostResolutionException)) throw error;
  }
}

/** By name only: one server can be saved with http and with https, or with and without a port. */
export const sameHost = (one: string, other: string): boolean => new URL(one).hostname === new URL(other).hostname;
