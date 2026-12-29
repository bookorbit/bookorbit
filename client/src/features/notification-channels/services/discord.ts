import { MessagesSquare } from '@lucide/vue'
import { discordWebhookAddress } from '@bookorbit/types'

import { PROBLEM, isKept, secretDraft, type ChannelServiceRules, type FieldProblems, type SecretDraft } from './channel-service'

export interface DiscordDraft {
  url: SecretDraft
}

const WORDS = 'notificationChannels.services.discord.errors'

export const discordService: ChannelServiceRules<DiscordDraft> = {
  icon: MessagesSquare,
  color: 'var(--pill-source-indigo)',
  group: 'phoneAndChat',

  draft: (saved) => ({ url: secretDraft(saved?.discord?.hasSecret) }),

  input: ({ url }, saved) => ({ discord: isKept(url, saved?.discord?.hasSecret) ? {} : { url: url.value.trim() } }),

  check({ url }, saved): FieldProblems {
    if (isKept(url, saved?.discord?.hasSecret)) return {}
    if (!url.value.trim()) return { url: `${PROBLEM}.discordMissing` }
    return discordWebhookAddress(url.value) ? {} : { url: `${PROBLEM}.discordInvalid` }
  },

  refused: { url: `${PROBLEM}.discordInvalid` },

  testProblem: (code): FieldProblems =>
    code === 'gone' || code === 'unauthorized' || code === 'recipient_refused' ? { url: `${WORDS}.${code}` } : {},

  // The rest of the address is the secret.
  place: () => ['discord.com'],
}
