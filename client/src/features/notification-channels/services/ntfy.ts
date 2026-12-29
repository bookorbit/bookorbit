import { BellRing } from '@lucide/vue'

import {
  PROBLEM,
  httpAddress,
  isSecretOpen,
  plainAddress,
  secretDraft,
  type ChannelServiceRules,
  type FieldProblems,
  type SavedDestination,
  type SecretDraft,
} from './channel-service'
import { topicProblem } from './ntfy-sharing'

export interface NtfyDraft {
  server: string
  topic: string
  token: SecretDraft
}

const PUBLIC_SERVER = 'ntfy.sh'

/** Whether a saved token may stay. It is never sent to another server, so a new address asks for it again. */
export function canKeepNtfyToken(draft: NtfyDraft, saved: SavedDestination): boolean {
  return saved?.ntfy?.hasSecret === true && plainAddress(draft.server) === plainAddress(saved.ntfy.server)
}

export function isNtfyTokenOpen(draft: NtfyDraft, saved: SavedDestination): boolean {
  return isSecretOpen(draft.token, saved?.ntfy?.hasSecret === true, canKeepNtfyToken(draft, saved))
}

export function isPublicNtfy(server: string): boolean {
  return httpAddress(server)?.hostname === PUBLIC_SERVER
}

export const ntfyService: ChannelServiceRules<NtfyDraft> = {
  icon: BellRing,
  color: 'var(--pill-source-green)',
  group: 'phoneAndChat',

  draft: (saved) => ({
    server: saved?.ntfy?.server ?? '',
    topic: saved?.ntfy?.topic ?? '',
    token: secretDraft(saved?.ntfy?.hasSecret),
  }),

  input({ server, topic, token }) {
    const value = token.value.trim()
    return { ntfy: { server: server.trim(), topic: topic.trim(), ...(token.none ? { token: null } : value ? { token: value } : {}) } }
  },

  check(draft, saved) {
    const problems: FieldProblems = {}
    if (!draft.server.trim()) problems.server = `${PROBLEM}.serverMissing`
    else if (!httpAddress(draft.server)) problems.server = `${PROBLEM}.addressInvalid`
    Object.assign(problems, topicProblem(draft.topic))
    if (isNtfyTokenOpen(draft, saved)) problems.token = `${PROBLEM}.tokenAgain`
    return problems
  },

  refused: { server: `${PROBLEM}.addressInvalid`, topic: `${PROBLEM}.topicInvalid`, token: `${PROBLEM}.tokenInvalid` },

  testProblem: (code): FieldProblems => (code === 'unauthorized' || code === 'forbidden' ? { token: `${PROBLEM}.tokenRefused` } : {}),

  arrivedHint: 'notificationChannels.services.ntfy.testHint',

  place: ({ ntfy }) => (ntfy ? [httpAddress(ntfy.server)?.host ?? ntfy.server, ntfy.topic] : []),
}
