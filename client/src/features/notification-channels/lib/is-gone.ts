import { ApiError } from '@/lib/api-json'

/** What the request was about does not exist any more: somebody else deleted it, or its time was up. */
export const isGone = (reason: unknown): boolean => reason instanceof ApiError && reason.status === 404
