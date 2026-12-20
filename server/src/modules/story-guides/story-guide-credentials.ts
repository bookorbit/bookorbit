import { ForbiddenException } from '@nestjs/common';

import { apiKeyCredentialOf, type RequestUser } from '../../common/types/request-user';

/** The second lock behind the routes' `@InteractiveOnly()`: a caller that reaches a guide another way is still refused. */
export function refuseApiKey(user: Pick<RequestUser, 'credential'>): void {
  if (apiKeyCredentialOf(user)) {
    throw new ForbiddenException({ message: 'API keys cannot use story guides', errorCode: 'API_KEY_ROUTE_FORBIDDEN' });
  }
}
