import type { CustomMetadataFieldSummary, SmartScope } from '@bookorbit/types'
import { describe, expect, it } from 'vitest'
import { exportScopeTemplate, parseScopeTemplate, scopeReferences, serializeScopeTemplate } from '../smart-scope-transfer'

const scope: SmartScope = {
  id: 95,
  userId: 289,
  name: 'Priority reads',
  icon: 'custom:local-only',
  filter: {
    type: 'group',
    join: 'AND',
    rules: [
      { type: 'rule', field: 'custom:77', operator: 'isTrue' },
      { type: 'rule', field: 'collection', operator: 'isNotEmpty' },
    ],
  },
  defaultSort: [{ field: 'custom:77', dir: 'asc' }],
  isPublic: true,
  coverAspectRatio: '2/3',
  syncToKobo: true,
  koboSyncEnabled: true,
  isOwner: true,
  displayOrder: 0,
  createdAt: '',
  updatedAt: '',
}

const field: CustomMetadataFieldSummary = {
  id: 77,
  label: 'Next to read',
  type: 'boolean',
  displayOrder: 0,
  archivedAt: null,
  enabledLibraryIds: [33],
}

describe('smart scope templates', () => {
  it('shares one portable custom field reference across filter and sort and leaves account settings behind', () => {
    const template = exportScopeTemplate(scope, [field])
    const text = serializeScopeTemplate(template)

    expect(template).toEqual({
      format: 'bookorbit.smart-scope',
      version: 1,
      name: scope.name,
      coverAspectRatio: '2/3',
      icon: 'Aperture',
      filter: {
        type: 'group',
        join: 'AND',
        rules: [
          { type: 'rule', field: 'custom:1', operator: 'isTrue' },
          { type: 'rule', field: 'collection', operator: 'isNotEmpty' },
        ],
      },
      defaultSort: [{ field: 'custom:1', dir: 'asc' }],
      customFields: [{ label: 'Next to read', type: 'boolean' }],
    })
    expect(parseScopeTemplate(text)).toEqual(template)
    expect(scopeReferences(template)).toEqual([{ key: 'custom:1', kind: 'customField', label: 'Next to read', type: 'boolean' }])
  })

  it('rejects unsupported versions and missing or incompatible custom field definitions', () => {
    const template = exportScopeTemplate(scope, [field])

    expect(() => parseScopeTemplate(JSON.stringify({ ...template, version: 2 }))).toThrow('unsupportedVersion')
    expect(() => parseScopeTemplate(JSON.stringify({ ...template, customFields: [] }))).toThrow('invalid')
    expect(() => parseScopeTemplate(JSON.stringify({ ...template, customFields: [{ label: field.label, type: 'text' }] }))).toThrow('invalid')
    expect(() => exportScopeTemplate(scope, [{ ...field, archivedAt: '2026-01-01' }])).toThrow('missingCustomField')
  })

  it('carries CAWPILE rules and sorts across unchanged, with no reference to map', () => {
    const cawpileScope: SmartScope = {
      ...scope,
      filter: {
        type: 'group',
        join: 'AND',
        rules: [
          { type: 'rule', field: 'cawpileScore', operator: 'between', value: 7, valueTo: 8.9 },
          { type: 'rule', field: 'cawpileKind', operator: 'eq', value: 'nonfiction' },
          { type: 'rule', field: 'cawpileW', operator: 'gte', value: 9 },
          { type: 'rule', field: 'cawpileE', operator: 'isEmpty' },
        ],
      },
      defaultSort: [
        { field: 'cawpileScore', dir: 'desc' },
        { field: 'cawpileC', dir: 'asc' },
      ],
    }

    const template = exportScopeTemplate(cawpileScope, [])

    expect(template.filter).toEqual(cawpileScope.filter)
    expect(template.defaultSort).toEqual(cawpileScope.defaultSort)
    expect(parseScopeTemplate(serializeScopeTemplate(template))).toEqual(template)
    expect(scopeReferences(template)).toEqual([])
  })

  it('refuses CAWPILE values the server would refuse', () => {
    const template = exportScopeTemplate({ ...scope, filter: null, defaultSort: [] }, [])
    const withRule = (rule: Record<string, unknown>) =>
      JSON.stringify({ ...template, filter: { type: 'group', join: 'AND', rules: [{ type: 'rule', ...rule }] } })

    expect(() => parseScopeTemplate(withRule({ field: 'cawpileW', operator: 'gte', value: 11 }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileW', operator: 'gte', value: 7.5 }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileW', operator: 'gte', value: '8' }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileScore', operator: 'gte', value: 8.65 }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileScore', operator: 'between', value: 7, valueTo: 10.5 }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileKind', operator: 'eq', value: 'poetry' }))).toThrow('invalid')
    expect(() => parseScopeTemplate(withRule({ field: 'cawpileKind', operator: 'gte', value: 'fiction' }))).toThrow('invalid')
    expect(parseScopeTemplate(withRule({ field: 'cawpileScore', operator: 'lte', value: 8.6 })).filter?.rules).toEqual([
      { type: 'rule', field: 'cawpileScore', operator: 'lte', value: 8.6 },
    ])
  })
})
