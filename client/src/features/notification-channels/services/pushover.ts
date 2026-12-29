import { Smartphone } from '@lucide/vue'
import { PUSHOVER_KEY_PATTERN, type ChannelErrorCode } from '@bookorbit/types'

import {
  NO_READER_CONFIG,
  PROBLEM,
  isKept,
  secretDraft,
  type ChannelServiceRules,
  type ChannelSharingRules,
  type FieldProblems,
  type SecretDraft,
} from './channel-service'

export interface PushoverDraft {
  applicationToken: SecretDraft
  userKey: SecretDraft
}
export type PushoverReaderDraft = Pick<PushoverDraft, 'userKey'>

const WORDS = 'notificationChannels.services.pushover'

/** Pushover names neither of them, but says which one is wrong. */
function refusedKey(code: ChannelErrorCode): FieldProblems {
  if (code === 'unauthorized') return { applicationToken: `${WORDS}.errors.unauthorized` }
  return code === 'recipient_refused' ? { userKey: `${WORDS}.errors.recipient_refused` } : {}
}

function keyProblem(key: SecretDraft, saved: boolean | undefined, missing: string): string | null {
  if (isKept(key, saved)) return null
  if (!key.value.trim()) return `${PROBLEM}.${missing}`
  return PUSHOVER_KEY_PATTERN.test(key.value.trim()) ? null : `${PROBLEM}.pushoverInvalid`
}

export const pushoverService: ChannelServiceRules<PushoverDraft> = {
  icon: Smartphone,
  color: 'var(--pill-source-teal)',
  group: 'phoneAndChat',

  draft: (saved) => ({ applicationToken: secretDraft(saved?.pushover?.hasSecret), userKey: secretDraft(saved?.pushover?.hasSecret) }),

  input({ applicationToken, userKey }, saved) {
    const usable = saved?.pushover?.hasSecret
    return {
      pushover: {
        ...(isKept(applicationToken, usable) ? {} : { applicationToken: applicationToken.value.trim() }),
        ...(isKept(userKey, usable) ? {} : { userKey: userKey.value.trim() }),
      },
    }
  },

  check({ applicationToken, userKey }, saved) {
    const usable = saved?.pushover?.hasSecret
    const problems = {
      applicationToken: keyProblem(applicationToken, usable, 'pushoverTokenMissing'),
      userKey: keyProblem(userKey, usable, 'pushoverKeyMissing'),
    }
    return Object.fromEntries(Object.entries(problems).filter((entry): entry is [string, string] => entry[1] !== null))
  },

  refused: { applicationToken: `${PROBLEM}.pushoverInvalid`, userKey: `${PROBLEM}.pushoverInvalid` },

  testProblem: refusedKey,

  arrivedHint: `${WORDS}.testHint`,

  place: () => [],
}

export const pushoverSharing: ChannelSharingRules<PushoverReaderDraft> = {
  reader: {
    draft: (saved) => ({ userKey: secretDraft(saved?.readerPart?.pushover?.hasSecret) }),
    input: ({ userKey }, saved) => ({
      pushover: isKept(userKey, saved?.readerPart?.pushover?.hasSecret) ? {} : { userKey: userKey.value.trim() },
    }),
    check({ userKey }, saved): FieldProblems {
      const problem = keyProblem(userKey, saved?.readerPart?.pushover?.hasSecret, 'pushoverOwnKeyMissing')
      return problem ? { userKey: problem } : {}
    },
    refused: { userKey: `${PROBLEM}.pushoverInvalid` },
    // The token is the admin's.
    testProblem: (code): FieldProblems => (code === 'recipient_refused' ? refusedKey(code) : {}),
    arrivedHint: `${WORDS}.sharedTestHint`,
  },
  readerPlace: () => [],
  ...NO_READER_CONFIG,
}
