import { BadRequestException, ConflictException, HttpException, HttpStatus, NotFoundException } from '@nestjs/common';
import type { ChannelRequestError } from '@bookorbit/types';

import { InvalidDestinationError } from './channel-adapter';

export function refused(
  Exception: typeof BadRequestException | typeof ConflictException,
  errorCode: ChannelRequestError,
  message: string,
  errorMeta?: Record<string, string | number>,
): HttpException {
  return new Exception({ message, errorCode, ...(errorMeta ? { errorMeta } : {}) });
}

export const invalidDestination = (
  errorCode: ChannelRequestError,
  field: string,
  message: string,
  place?: Record<string, string | number>,
): HttpException => refused(BadRequestException, errorCode, message, { ...place, field });

export const limitReached = (limit: number): HttpException =>
  refused(ConflictException, 'CHANNEL_LIMIT_REACHED', `There are ${limit} channels already`, { limit });

export const channelNotFound = (): HttpException => new NotFoundException('Notification channel not found');

export const channelNotConfirmed = (): HttpException =>
  refused(ConflictException, 'CHANNEL_NOT_CONFIRMED', 'Nothing is sent there before its reader has confirmed it');

export const serviceUnreachable = (): HttpException =>
  refused(ConflictException, 'SERVICE_UNREACHABLE', 'The service does not answer as it should right now');

/** A limit for one person that ends by itself. */
export const tooMany = (errorCode: ChannelRequestError, limit: number, message: string, waitMs: number): HttpException =>
  new HttpException(
    { message, errorCode, errorMeta: { limit }, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) },
    HttpStatus.TOO_MANY_REQUESTS,
  );

export const sharedChannelUnavailable = (): HttpException =>
  refused(ConflictException, 'SHARED_CHANNEL_UNAVAILABLE', 'The shared channel is no longer available');

/** Runs a check of an adapter, and says what it refuses as the API does. */
export async function checked<T>(check: () => T | Promise<T>): Promise<T> {
  try {
    return await check();
  } catch (error) {
    throw error instanceof InvalidDestinationError ? invalidDestination(error.errorCode, error.field, error.message, error.place) : error;
  }
}
