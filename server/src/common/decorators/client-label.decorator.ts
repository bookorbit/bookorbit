import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { RequestUser } from '../types/request-user';
import { clientLabel } from '../utils/client-label.utils';

/** The device, app or browser making the request, as a reader would name it. Null when unknown. */
export const ClientLabel = createParamDecorator((_: unknown, ctx: ExecutionContext): string | null => {
  const request = ctx.switchToHttp().getRequest<{ user?: RequestUser; headers: Record<string, string | string[] | undefined> }>();
  const userAgent = request.headers['user-agent'];
  return clientLabel(request.user, Array.isArray(userAgent) ? userAgent[0] : userAgent);
});
