import { isBookRequestMediaKind, type BookRequestItem, type BookRequestMediaKind, type BookRequestStatus } from '@bookorbit/types'

/** One request this person made or follows, as much of it as a screen needs to say where it stands. */
export interface FollowedRequest {
  id: number
  mediaKind: BookRequestMediaKind
  status: BookRequestStatus
}

export function followedRequests(requests: readonly BookRequestItem[]): FollowedRequest[] {
  return requests.flatMap(({ id, mediaKind, status }) => (isBookRequestMediaKind(mediaKind) ? [{ id, mediaKind, status }] : []))
}
