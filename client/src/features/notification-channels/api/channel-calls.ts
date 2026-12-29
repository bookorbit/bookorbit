import type {
  ChannelTestResult,
  CreatePersonalChannelRequest,
  CreateSharedChannelRequest,
  PersonalChannel,
  SharedChannel,
  SharedChannelList,
  TestPersonalChannelRequest,
  TestSharedChannelRequest,
  UpdateSharedChannelRequest,
} from '@bookorbit/types'

export type AnyChannel = SharedChannel | PersonalChannel

/** What the lists of both kinds have in common. */
export interface ChannelListOf<C extends AnyChannel> extends Omit<SharedChannelList, 'channels'> {
  channels: C[]
}

/** Requests as the form makes them. What only a shared channel has is left out for a personal one, and the other way round. */
export type ChannelCreateRequest = CreateSharedChannelRequest & Pick<CreatePersonalChannelRequest, 'sharedChannelId'>
export type ChannelUpdateRequest = UpdateSharedChannelRequest
export type ChannelTestRequest = TestSharedChannelRequest & Pick<TestPersonalChannelRequest, 'sharedChannelId'>

/** The calls behind a list of channels and its sheet. Shared and personal ones each bring their own. */
export interface ChannelCalls<C extends AnyChannel, L extends ChannelListOf<C> = ChannelListOf<C>> {
  list(): Promise<L>
  create(request: ChannelCreateRequest): Promise<C>
  update(id: number, request: ChannelUpdateRequest): Promise<C>
  remove(id: number): Promise<void>
  test(request: ChannelTestRequest): Promise<ChannelTestResult>
}
