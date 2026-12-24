import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { from, lastValueFrom, type Observable } from 'rxjs';

import { runWithRequestSignal, withRequestAbort } from '../utils/request-abort.utils';

/** Lets the services behind a route see that its client has hung up, through `currentRequestSignal()`. */
@Injectable()
export class RequestAbortInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    return from(
      withRequestAbort(http.getRequest<FastifyRequest>(), http.getResponse<FastifyReply>(), (signal) =>
        runWithRequestSignal(signal, () => lastValueFrom<unknown, undefined>(next.handle(), { defaultValue: undefined })),
      ),
    );
  }
}
