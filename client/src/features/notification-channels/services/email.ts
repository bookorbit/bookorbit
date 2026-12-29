import { Mail } from '@lucide/vue'
import { CHANNEL_LIMITS } from '@bookorbit/types'

import { formatNumber } from '@/i18n/formatters'
import { NO_READER_CONFIG, PROBLEM, type ChannelServiceRules, type ChannelSharingRules, type FieldProblems } from './channel-service'

export interface EmailDraft {
  mailServerId: number | null
  addresses: string[]
}
export interface EmailReaderDraft {
  address: string
}

/** Roughly. The server looks closer. */
const EMAIL = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()".]{2,}$/

export const isEmailAddress = (value: string): boolean => value.length <= CHANNEL_LIMITS.emailAddressLength && EMAIL.test(value)

const WORDS = 'notificationChannels.services.email'

export const emailService: ChannelServiceRules<EmailDraft> = {
  icon: Mail,
  color: 'var(--pill-source-orange)',
  group: 'everythingElse',

  draft: (saved) => ({ mailServerId: saved?.email?.mailServerId ?? null, addresses: [...(saved?.email?.addresses ?? [])] }),

  input: ({ mailServerId, addresses }) => ({ email: { ...(mailServerId === null ? {} : { mailServerId }), addresses } }),

  check({ mailServerId, addresses }) {
    const problems: FieldProblems = {}
    if (mailServerId === null) problems.mailServerId = `${PROBLEM}.mailServerMissing`
    if (addresses.length === 0) problems.addresses = `${PROBLEM}.addressesMissing`
    else if (addresses.length > CHANNEL_LIMITS.emailAddresses) problems.addresses = `${PROBLEM}.addressesTooMany`
    else if (!addresses.every(isEmailAddress)) problems.addresses = `${PROBLEM}.addressesInvalid`
    return problems
  },

  refused: { mailServerId: `${PROBLEM}.mailServerMissing`, addresses: `${PROBLEM}.addressesInvalid` },

  testProblem(code): FieldProblems {
    if (code === 'gone' || code === 'unauthorized' || code === 'forbidden') return { mailServerId: `${WORDS}.errors.${code}` }
    return code === 'recipient_refused' ? { addresses: `${WORDS}.errors.recipient_refused` } : {}
  },

  arrivedHint: `${WORDS}.testHint`,

  place({ email }) {
    const [first, ...more] = email?.addresses ?? []
    if (first === undefined) return []
    return [more.length > 0 ? `${first} +${formatNumber(more.length)}` : first]
  },

  answer: String,
}

export const emailSharing: ChannelSharingRules<EmailReaderDraft> = {
  reader: {
    draft: (saved) => ({ address: saved?.readerPart?.email?.address ?? '' }),
    input: ({ address }) => ({ email: { address: address.trim() } }),
    check({ address }): FieldProblems {
      if (!address.trim()) return { address: `${PROBLEM}.emailMissing` }
      return isEmailAddress(address.trim()) ? {} : { address: `${PROBLEM}.emailInvalid` }
    },
    refused: { address: `${PROBLEM}.emailInvalid` },
    testProblem: (code): FieldProblems => (code === 'recipient_refused' ? { address: `${WORDS}.errors.recipient_refused` } : {}),
    arrivedHint: `${WORDS}.sharedTestHint`,
  },
  readerPlace: ({ email }) => (email ? [email.address] : []),
  ...NO_READER_CONFIG,
}
