import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import { type CanActivate, Controller, Get, Injectable, NotFoundException, UseGuards, UseInterceptors } from '@nestjs/common';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';

import { ClientClosedRequestException, currentRequestSignal } from '../utils/request-abort.utils';
import { RequestAbortInterceptor } from './request-abort.interceptor';

let handlerStarted: () => void;
let handlerSignal: AbortSignal | undefined;
let releaseGuard: Promise<void> = Promise.resolve();
let guardReached: () => void = () => undefined;

@Injectable()
class SlowGuard implements CanActivate {
  async canActivate(): Promise<boolean> {
    guardReached();
    await releaseGuard;
    return true;
  }
}

@Controller()
class ProbeController {
  @Get('answers')
  @UseInterceptors(RequestAbortInterceptor)
  answers() {
    return { aborted: currentRequestSignal()?.aborted };
  }

  @Get('plain')
  plain() {
    return { hasSignal: currentRequestSignal() !== undefined };
  }

  @Get('fails')
  @UseInterceptors(RequestAbortInterceptor)
  fails() {
    throw new NotFoundException('no such listing');
  }

  @Get('waits')
  @UseGuards(SlowGuard)
  @UseInterceptors(RequestAbortInterceptor)
  async waits() {
    await Promise.resolve();
    const signal = currentRequestSignal();
    handlerSignal = signal;
    handlerStarted();
    if (!signal?.aborted) await new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }));
    return {};
  }
}

describe('RequestAbortInterceptor', () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ProbeController], providers: [SlowGuard] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app.close();
  });

  function open(path: string) {
    const { port } = app.getHttpServer().address() as AddressInfo;
    const client = httpRequest({ host: '127.0.0.1', port, path });
    client.on('error', () => undefined);
    client.end();
    return client;
  }

  it('hands the handler a live signal and passes its answer through', async () => {
    const response = await app.inject({ method: 'GET', url: '/answers' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ aborted: false });
  });

  it("passes the handler's own error through", async () => {
    const response = await app.inject({ method: 'GET', url: '/fails' });
    expect(response.statusCode).toBe(404);
  });

  it('leaves routes without it with no signal', async () => {
    const response = await app.inject({ method: 'GET', url: '/plain' });
    expect(response.json()).toEqual({ hasSignal: false });
  });

  it('aborts when the client hangs up while the handler works', async () => {
    const started = new Promise<void>((resolve) => (handlerStarted = resolve));
    const client = open('/waits');
    await started;
    expect(handlerSignal?.aborted).toBe(false);

    client.destroy();
    await vi.waitFor(() => expect(handlerSignal?.aborted).toBe(true));
    expect(handlerSignal?.reason).toBeInstanceOf(ClientClosedRequestException);
  });

  it('starts out aborted when the client hung up while the guards ran', async () => {
    let release!: () => void;
    releaseGuard = new Promise((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (guardReached = resolve));
    const started = new Promise<void>((resolve) => (handlerStarted = resolve));
    const closed = new Promise<void>((resolve) => {
      app
        .getHttpServer()
        .once('request', (_req: unknown, res: { once: (event: string, listener: () => void) => void }) => res.once('close', resolve));
    });

    const client = open('/waits');
    await reached;
    client.destroy();
    await closed;
    release();
    await started;
    expect(handlerSignal?.aborted).toBe(true);
  });
});
