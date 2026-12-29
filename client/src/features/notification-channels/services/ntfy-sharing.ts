import { NTFY_TOPIC_PATTERN } from '@bookorbit/types'

import { PROBLEM, httpAddress, type ChannelSharingRules, type FieldProblems } from './channel-service'

export interface NtfyReaderDraft {
  topic: string
}

/** Without those that look alike: the topic is typed into a phone. */
const LETTERS = '23456789abcdefghjkmnpqrstuvwxyz'
/** On most servers the topic is all that keeps others from reading along. */
const RANDOM_LETTERS = 8
const MAX_NAME = 20

/** "maya-7f3kq9xd". `getRandomValues` also works on a server opened over plain http. */
export function suggestTopic(username: string): string {
  const name = username
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .slice(0, MAX_NAME)
    .trim()
    .replaceAll(' ', '-')
  const letters: string[] = []
  while (letters.length < RANDOM_LETTERS) {
    const [byte = 0] = crypto.getRandomValues(new Uint8Array(1))
    // The rest of a byte would make the first letters likelier than the others.
    if (byte < 256 - (256 % LETTERS.length)) letters.push(LETTERS.charAt(byte % LETTERS.length))
  }
  return [name || 'books', letters.join('')].join('-')
}

export function topicProblem(topic: string): FieldProblems {
  if (!topic.trim()) return { topic: `${PROBLEM}.topicMissing` }
  return NTFY_TOPIC_PATTERN.test(topic.trim()) ? {} : { topic: `${PROBLEM}.topicInvalid` }
}

export const ntfySharing: ChannelSharingRules<NtfyReaderDraft> = {
  reader: {
    draft: (saved, { username }) => ({ topic: saved?.readerPart?.ntfy?.topic ?? suggestTopic(username) }),
    input: ({ topic }) => ({ ntfy: { topic: topic.trim() } }),
    check: ({ topic }) => topicProblem(topic),
    refused: { topic: `${PROBLEM}.topicInvalid` },
    taken: { topic: `${PROBLEM}.topicTaken` },
    arrivedHint: 'notificationChannels.services.ntfy.sharedTestHint',
  },

  readerPlace: ({ ntfy }) => (ntfy ? [ntfy.topic] : []),

  checkConfig({ server = '' }): FieldProblems {
    if (!server.trim()) return { 'readerConfig.server': `${PROBLEM}.readerServerMissing` }
    return httpAddress(server) ? {} : { 'readerConfig.server': `${PROBLEM}.addressInvalid` }
  },
  refusedConfig: { 'readerConfig.server': `${PROBLEM}.addressInvalid` },
}
