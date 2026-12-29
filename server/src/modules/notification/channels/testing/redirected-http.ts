import { ChannelHttp, type ChannelRequestInit } from '../channel-http';

/** For a service with one address of its own: everything goes to a stand-in, and nothing leaves this machine. */
export class RedirectedHttp extends ChannelHttp {
  readonly urls: string[] = [];

  constructor(private readonly standIn: () => string) {
    super();
  }

  override request(url: string, init: ChannelRequestInit) {
    this.urls.push(url);
    const { pathname, search } = new URL(url);
    return super.request(`${this.standIn()}${pathname}${search}`, { ...init, allowPrivate: true });
  }
}
