import type { Component } from 'vue'
import { Megaphone, Send, User, Users } from '@lucide/vue'
import { TELEGRAM_TOKEN_PATTERN, type TelegramChat } from '@bookorbit/types'

import {
  NO_READER_CONFIG,
  PROBLEM,
  isKept,
  secretDraft,
  type ChannelServiceRules,
  type ChannelSharingRules,
  type FieldProblems,
  type SavedDestination,
  type SecretDraft,
} from './channel-service'

export interface TelegramDraft {
  token: SecretDraft
  /** The name of the bot the chat belongs to, without the @. Null until Telegram said it. */
  bot: string | null
  chat: TelegramChat | null
}

const WORDS = 'notificationChannels.services.telegram'

export const keepsBot = (draft: TelegramDraft, saved: SavedDestination): boolean => isKept(draft.token, saved?.telegram?.hasSecret)
export const isBotToken = (value: string): boolean => TELEGRAM_TOKEN_PATTERN.test(value.trim())

export const telegramService: ChannelServiceRules<TelegramDraft> = {
  icon: Send,
  color: 'var(--pill-source-blue)',
  group: 'phoneAndChat',

  draft: (saved) => ({
    token: secretDraft(saved?.telegram?.hasSecret),
    bot: saved?.telegram?.bot ?? null,
    chat: saved?.telegram ? { ...saved.telegram.chat } : null,
  }),

  input: (draft, saved) => ({
    telegram: {
      ...(keepsBot(draft, saved) ? {} : { token: draft.token.value.trim() }),
      ...(draft.chat ? { chatId: draft.chat.id } : {}),
    },
  }),

  check(draft, saved): FieldProblems {
    if (!keepsBot(draft, saved)) {
      if (!draft.token.value.trim()) return { token: `${PROBLEM}.botTokenMissing` }
      if (!isBotToken(draft.token.value)) return { token: `${PROBLEM}.botTokenInvalid` }
    }
    return draft.chat ? {} : { chatId: `${PROBLEM}.chatMissing` }
  },

  refused: { token: `${PROBLEM}.botTokenRefused`, chatId: `${PROBLEM}.chatRefused` },

  testProblem(code): FieldProblems {
    if (code === 'unauthorized') return { token: `${WORDS}.errors.unauthorized` }
    return code === 'recipient_refused' ? { chatId: `${WORDS}.errors.recipient_refused` } : {}
  },

  arrivedHint: `${WORDS}.testHint`,

  place: ({ telegram }) => (telegram ? [`@${telegram.bot}`, telegram.chat.name] : []),
}

/** The chat is found by starting the bot, so there is nothing to fill in. */
export const telegramSharing: ChannelSharingRules<Record<string, never>> = {
  reader: {
    draft: () => ({}),
    input: () => ({ telegram: {} }),
    check: () => ({}),
    refused: {},
    arrivedHint: `${WORDS}.sharedTestHint`,
  },
  readerPlace: ({ telegram }) => (telegram?.chat ? [telegram.chat.name] : []),
  ...NO_READER_CONFIG,
}

export const CHAT_ICONS: Record<TelegramChat['kind'], Component> = { private: User, group: Users, channel: Megaphone }
