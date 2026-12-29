import { Megaphone } from '@lucide/vue'
import { APPRISE_KEY_PATTERN, APPRISE_TAGS_PATTERN, CHANNEL_LIMITS } from '@bookorbit/types'

import {
  NO_READER_CONFIG,
  PROBLEM,
  httpAddress,
  isKept,
  isSecretOpen,
  plainAddress,
  secretDraft,
  type ChannelServiceRules,
  type ChannelSharingRules,
  type FieldProblems,
  type SavedDestination,
  type SecretDraft,
} from './channel-service'

export interface AppriseDraft {
  server: string
  key: SecretDraft
  tags: string
  username: string
  password: SecretDraft
}
export type AppriseReaderDraft = Pick<AppriseDraft, 'key'>

const WORDS = 'notificationChannels.services.apprise'

/** The saved key and password are never sent to another server. */
export const keepsApprise = (draft: AppriseDraft, saved: SavedDestination): boolean =>
  saved?.apprise?.hasSecret === true && plainAddress(draft.server) === plainAddress(saved.apprise.server)

export const canKeepPassword = (draft: AppriseDraft, saved: SavedDestination): boolean =>
  saved?.apprise?.hasPassword === true && keepsApprise(draft, saved)

export const isPasswordOpen = (draft: AppriseDraft, saved: SavedDestination): boolean =>
  isSecretOpen(draft.password, saved?.apprise?.hasPassword === true, canKeepPassword(draft, saved))

function keyProblem(key: SecretDraft, usable: boolean): FieldProblems {
  if (isKept(key, usable)) return {}
  if (!key.value.trim()) return { key: `${PROBLEM}.keyMissing` }
  return APPRISE_KEY_PATTERN.test(key.value.trim()) ? {} : { key: `${PROBLEM}.keyInvalid` }
}

export const appriseService: ChannelServiceRules<AppriseDraft> = {
  icon: Megaphone,
  color: 'var(--pill-source-red)',
  group: 'everythingElse',
  withoutCover: true,

  draft: (saved) => ({
    server: saved?.apprise?.server ?? '',
    key: secretDraft(saved?.apprise?.hasSecret),
    tags: saved?.apprise?.tags ?? '',
    username: saved?.apprise?.username ?? '',
    password: secretDraft(saved?.apprise?.hasPassword),
  }),

  input(draft, saved) {
    const { server, key, tags, username, password } = draft
    return {
      apprise: {
        server: server.trim(),
        ...(isKept(key, keepsApprise(draft, saved)) ? {} : { key: key.value.trim() }),
        tags: tags.trim(),
        username: username.trim(),
        ...(password.none ? { password: null } : password.value ? { password: password.value } : {}),
      },
    }
  },

  check(draft, saved) {
    const { server, key, tags, username, password } = draft
    const problems: FieldProblems = keyProblem(key, keepsApprise(draft, saved))
    if (!server.trim()) problems.server = `${PROBLEM}.serverAddressMissing`
    else if (!httpAddress(server)) problems.server = `${PROBLEM}.addressInvalid`
    if (tags.trim() && (tags.trim().length > CHANNEL_LIMITS.appriseTagsLength || !APPRISE_TAGS_PATTERN.test(tags.trim()))) {
      problems.tags = `${PROBLEM}.tagsInvalid`
    }
    if (username.includes(':')) problems.username = `${PROBLEM}.usernameInvalid`
    else if (!username.trim() && (password.value || isKept(password, canKeepPassword(draft, saved)))) {
      problems.username = `${PROBLEM}.usernameMissing`
    }
    if (isPasswordOpen(draft, saved)) problems.password = `${PROBLEM}.passwordAgain`
    return problems
  },

  refused: {
    server: `${PROBLEM}.addressInvalid`,
    key: `${PROBLEM}.keyInvalid`,
    tags: `${PROBLEM}.tagsInvalid`,
    username: `${PROBLEM}.usernameInvalid`,
    password: `${PROBLEM}.passwordAgain`,
  },

  testProblem(code): FieldProblems {
    if (code === 'unauthorized' || code === 'forbidden') return { username: `${PROBLEM}.loginRefused` }
    return code === 'not_found' ? { key: `${WORDS}.errors.not_found` } : {}
  },

  arrivedHint: `${WORDS}.testHint`,

  // The key is a secret: whoever has it can send.
  place: ({ apprise }) => (apprise ? [httpAddress(apprise.server)?.host ?? apprise.server] : []),
}

export const appriseSharing: ChannelSharingRules<AppriseReaderDraft> = {
  reader: {
    draft: (saved) => ({ key: secretDraft(saved?.readerPart?.apprise?.hasSecret) }),
    input: ({ key }, saved) => ({ apprise: isKept(key, saved?.readerPart?.apprise?.hasSecret) ? {} : { key: key.value.trim() } }),
    check: ({ key }, saved) => keyProblem(key, saved?.readerPart?.apprise?.hasSecret === true),
    refused: { key: `${PROBLEM}.keyInvalid` },
    taken: { key: `${PROBLEM}.keyTaken` },
    testProblem: (code): FieldProblems => (code === 'not_found' ? { key: `${WORDS}.errors.not_found` } : {}),
    arrivedHint: `${WORDS}.sharedTestHint`,
  },
  readerPlace: () => [],
  ...NO_READER_CONFIG,
}
