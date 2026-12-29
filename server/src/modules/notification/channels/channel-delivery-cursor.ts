import { BadRequestException } from '@nestjs/common';

/** The last message of a page: the next one starts behind it, whatever has arrived above. */
export interface DeliveryCursor {
  createdAt: Date;
  id: string;
}

// The queue stamps its messages itself, so none has more than milliseconds.
const CURSOR = /^(\d{13})\.([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export function encodeDeliveryCursor({ createdAt, id }: DeliveryCursor): string {
  return Buffer.from(`${createdAt.getTime()}.${id}`, 'utf8').toString('base64url');
}

export function decodeDeliveryCursor(raw: string): DeliveryCursor {
  const [, time, id] = CURSOR.exec(Buffer.from(raw, 'base64url').toString('utf8')) ?? [];
  if (!time || !id) throw new BadRequestException('Invalid cursor');
  return { createdAt: new Date(Number(time)), id };
}
