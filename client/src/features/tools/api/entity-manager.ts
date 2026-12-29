import { api } from '@/lib/api'
import type { DeleteResult, EntityType, MergeResult, RenameResult } from '@bookorbit/types'

const BASE = '/api/v1/entity-manager'

export async function mergeEntities(
  entityType: EntityType,
  payload: { targetEntityId?: number; targetValue?: string; sourceEntityIds?: number[]; sourceValues?: string[]; writeFiles?: boolean },
): Promise<MergeResult> {
  const res = await api(`${BASE}/${entityType}/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`Failed to merge ${entityType}`)
  return res.json()
}

export async function renameEntity(
  entityType: EntityType,
  payload: { entityId?: number; currentValue?: string; newName: string; writeFiles?: boolean },
): Promise<RenameResult> {
  const res = await api(`${BASE}/${entityType}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`Failed to rename ${entityType}`)
  return res.json()
}

export async function deleteEntity(
  entityType: EntityType,
  payload: { entityId?: number; value?: string; mode?: 'soft' | 'hard' | 'inline'; writeFiles?: boolean },
): Promise<DeleteResult> {
  const res = await api(`${BASE}/${entityType}/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw new Error(`Failed to delete ${entityType}`)
  return res.json()
}
