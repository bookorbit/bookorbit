import { api } from '@/lib/api'
import type {
  RemarkableConnectionTestResult,
  RemarkableFolder,
  RemarkableSettings,
  SendToRemarkablePayload,
  SendToRemarkableResult,
  UpdateRemarkableSettingsPayload,
} from '@bookorbit/types'

const BASE = '/api/v1/remarkable'

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => ({}))
  return (body as { message?: string }).message ?? fallback
}

export async function fetchRemarkableSettings(): Promise<RemarkableSettings> {
  const res = await api(`${BASE}/settings`)
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to fetch reMarkable settings'))
  return res.json()
}

export async function updateRemarkableSettings(payload: UpdateRemarkableSettingsPayload): Promise<RemarkableSettings> {
  const res = await api(`${BASE}/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to save reMarkable settings'))
  return res.json()
}

export async function pairRemarkable(code: string): Promise<RemarkableSettings> {
  const res = await api(`${BASE}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to pair with reMarkable Cloud'))
  return res.json()
}

export async function disconnectRemarkable(): Promise<RemarkableSettings> {
  const res = await api(`${BASE}/pair`, {
    method: 'DELETE',
  })
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to disconnect reMarkable'))
  return res.json()
}

export async function testRemarkableConnection(): Promise<RemarkableConnectionTestResult> {
  const res = await api(`${BASE}/test`, {
    method: 'POST',
  })
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to test reMarkable connection'))
  return res.json()
}

export async function fetchRemarkableFolders(): Promise<RemarkableFolder[]> {
  const res = await api(`${BASE}/folders`)
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to fetch reMarkable folders'))
  return res.json()
}

export async function sendBookToRemarkable(payload: SendToRemarkablePayload): Promise<SendToRemarkableResult> {
  const res = await api(`${BASE}/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(await errorMessage(res, 'Failed to send book to reMarkable'))
  return res.json()
}
