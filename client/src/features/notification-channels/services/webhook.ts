import { Webhook } from '@lucide/vue'
import { WEBHOOK_SECRET_PREFIX, findChannelBodyFault, isProtectedWebhookHeader } from '@bookorbit/types'

import { PROBLEM, httpAddress, type ChannelServiceRules, type FieldProblems, type SavedDestination, type SecretDraft } from './channel-service'

export interface WebhookHeaderDraft {
  /** Only for the list on screen. */
  key: number
  name: string
  value: SecretDraft
}

export interface WebhookDraft {
  url: SecretDraft
  signingSecret: SecretDraft
  headers: WebhookHeaderDraft[]
  /** The text is also there after going back to the standard one, until the channel is saved. */
  body: { own: boolean; text: string }
}

const SECRET_BYTES = 32
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
/** What Node puts into a header: no line breaks, and nothing beyond Latin-1. */
const HEADER_VALUE = /^[\t\x20-\x7e\xa0-\xff]*$/

/** Standard Webhooks asks for 24 to 64 random bytes. `getRandomValues` also works on a server opened over plain http. */
export function newSigningSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES))
  return WEBHOOK_SECRET_PREFIX + btoa(String.fromCharCode(...bytes))
}

export function newHeader(headers: readonly WebhookHeaderDraft[]): WebhookHeaderDraft {
  return { key: Math.max(0, ...headers.map((header) => header.key)) + 1, name: '', value: { keep: false, value: '' } }
}

/** What was saved for one address is never sent to another. */
export function keepsWebhookSecrets(draft: WebhookDraft, saved: SavedDestination): boolean {
  return saved?.webhook?.hasSecret === true && draft.url.keep
}

/** A header that was saved with a value, which another address does not get. */
export function asksHeadersAgain(draft: WebhookDraft, saved: SavedDestination): boolean {
  if (!saved?.webhook?.hasSecret || keepsWebhookSecrets(draft, saved)) return false
  const known = saved.webhook.headerNames.map((name) => name.toLowerCase())
  return draft.headers.some((header) => !header.value.value && known.includes(header.name.trim().toLowerCase()))
}

function keepsHeader(header: WebhookHeaderDraft, draft: WebhookDraft, saved: SavedDestination): boolean {
  if (!header.value.keep || !keepsWebhookSecrets(draft, saved)) return false
  return saved?.webhook?.headerNames.some((name) => name.toLowerCase() === header.name.trim().toLowerCase()) ?? false
}

export interface HeaderFault {
  key: number
  part: 'name' | 'value'
  problem: string
}

/** The first header that is not right yet, so that the form can mark the box it is in. */
export function headerFault(draft: WebhookDraft, saved: SavedDestination): HeaderFault | null {
  const seen = new Set<string>()
  for (const header of draft.headers) {
    const name = header.name.trim()
    const fault = (part: HeaderFault['part'], problem: string): HeaderFault => ({ key: header.key, part, problem: `${PROBLEM}.${problem}` })
    if (!name) return fault('name', 'headerNameMissing')
    if (!HEADER_NAME.test(name)) return fault('name', 'headerNameInvalid')
    if (isProtectedWebhookHeader(name)) return fault('name', 'headerReserved')
    if (seen.has(name.toLowerCase())) return fault('name', 'headerTwice')
    if (!keepsHeader(header, draft, saved)) {
      if (!header.value.value) return fault('value', 'headerValueMissing')
      if (!HEADER_VALUE.test(header.value.value)) return fault('value', 'headerValueInvalid')
    }
    seen.add(name.toLowerCase())
  }
  return null
}

export const webhookService: ChannelServiceRules<WebhookDraft> = {
  icon: Webhook,
  color: 'var(--pill-source-pink)',
  group: 'everythingElse',
  machine: true,
  withoutCover: true,

  draft(saved) {
    const keep = saved?.webhook?.hasSecret === true
    return {
      url: { keep, value: '' },
      signingSecret: { keep, value: saved ? '' : newSigningSecret() },
      headers: (saved?.webhook?.headerNames ?? []).map((name, index) => ({ key: index + 1, name, value: { keep, value: '' } })),
      body: { own: typeof saved?.webhook?.bodyTemplate === 'string', text: saved?.webhook?.bodyTemplate ?? '' },
    }
  },

  input(draft, saved) {
    const kept = keepsWebhookSecrets(draft, saved)
    const bodyTemplate = draft.body.own ? draft.body.text : null
    return {
      webhook: {
        ...(kept ? {} : { url: draft.url.value.trim() }),
        ...(kept && draft.signingSecret.keep ? {} : { signingSecret: draft.signingSecret.value.trim() }),
        headers: draft.headers.map((header) => ({
          name: header.name.trim(),
          ...(keepsHeader(header, draft, saved) ? {} : { value: header.value.value }),
        })),
        ...(bodyTemplate === (saved?.webhook?.bodyTemplate ?? null) ? {} : { bodyTemplate }),
      },
    }
  },

  check(draft, saved) {
    const problems: FieldProblems = {}
    const kept = keepsWebhookSecrets(draft, saved)
    if (!kept && !draft.url.value.trim()) problems.url = `${PROBLEM}.urlMissing`
    else if (!kept && !httpAddress(draft.url.value)) problems.url = `${PROBLEM}.addressInvalid`

    const secret = draft.signingSecret.value.trim()
    if (!(kept && draft.signingSecret.keep)) {
      if (!secret) problems.signingSecret = `${PROBLEM}.signingSecretMissing`
      else if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) problems.signingSecret = `${PROBLEM}.signingSecretInvalid`
    }
    const fault = headerFault(draft, saved)
    if (fault) problems.headers = fault.problem
    if (draft.body.own && findChannelBodyFault(draft.body.text)) problems.bodyTemplate = `${PROBLEM}.bodyInvalid`
    return problems
  },

  refused: {
    url: `${PROBLEM}.addressInvalid`,
    signingSecret: `${PROBLEM}.signingSecretInvalid`,
    headers: `${PROBLEM}.headersInvalid`,
    bodyTemplate: `${PROBLEM}.bodyInvalid`,
  },

  hasWords: ({ body }) => body.own,

  place: ({ webhook }) => (webhook ? [webhook.host] : []),
}
