import type { CawpileRuleField, GroupRule, Rule, RuleField, RuleOperator, SortField } from '@bookorbit/types'
import {
  CAWPILE_SORT_FIELDS,
  cawpileSlotOfField,
  isCawpileRuleField,
  isCawpileVariant,
  isReadAlongFormatKey,
  parseCustomRuleFieldId,
  parseCustomSortFieldId,
  PLAIN_EPUB_FILTER_FORMAT,
} from '@bookorbit/types'
import { i18n } from '@/i18n'
import { formatNumber } from '@/i18n/formatters'
import { activeCustomFieldLabel } from '@/features/book/composables/useActiveCustomFields'
import { providerShortLabel } from '@/lib/provider-colors'
import { formatBytes } from '@/lib/formatting'
import { formatKeyName } from './book-formats'
import { formatCawpileScore } from './cawpile'
import { readStatusLabel } from './read-status-label'

// Resolved through the global composer rather than useI18n() because these helpers also run
// outside a component setup (useViewSort, plain computeds). Composer.t tracks the active locale,
// so computeds and templates calling these still re-evaluate on a language change.
const t = i18n.global.t

export function sortFieldLabel(field: SortField): string {
  const customFieldId = parseCustomSortFieldId(field)
  if (customFieldId === null) return t(`book.sort.fields.${field}`)
  // Custom field labels are user-authored, so they are shown as-is rather than translated.
  return activeCustomFieldLabel(customFieldId) ?? t('book.sort.customFieldFallback')
}

// Fields both catalogs name read the same everywhere, so the filter takes the sort catalog's label for these.
const SHARED_SORT_LABEL_FIELDS: ReadonlySet<RuleField> = new Set<RuleField>([
  'seriesIndex',
  'fileSize',
  'addedAt',
  'readProgress',
  ...CAWPILE_SORT_FIELDS,
])

export function fieldLabel(field: RuleField): string {
  const customFieldId = parseCustomRuleFieldId(field)
  if (customFieldId === null) return t(SHARED_SORT_LABEL_FIELDS.has(field) ? `book.sort.fields.${field}` : `book.filter.fields.${field}`)
  // Custom field labels are user-authored, so they are shown as-is rather than translated.
  return activeCustomFieldLabel(customFieldId) ?? t('book.filter.customFieldFallback')
}

/**
 * A CAWPILE field's name in the Filter and Sort pickers, under a CAWPILE heading that names the
 * method, so "Writing" rather than the "CAWPILE Writing" every other place reads.
 */
export function cawpilePickerLabel(field: CawpileRuleField): string {
  return t(`cawpile.fields.${field}`)
}

export function operatorLabel(operator: RuleOperator): string {
  return t(`book.filter.operators.${operator}`)
}

const NO_VALUE_OPS: RuleOperator[] = [
  'isEmpty',
  'isNotEmpty',
  'isMissing',
  'isPresent',
  'isUnread',
  'isInProgress',
  'isFinished',
  'isLocked',
  'isUnlocked',
  'isUpNext',
  'hasGaps',
  'isTrue',
  'isFalse',
]

function communityRatingProviderLabel(rule: Rule): string {
  if (rule.field !== 'communityRating' && rule.field !== 'communityRatingCount') return ''
  const provider = rule.provider ?? 'any'
  if (provider === 'any') return t('book.filter.anyProvider')
  return providerShortLabel(provider)
}

export function ruleToParts(rule: Rule): { field: string; operator: string; value: string | null } {
  const field =
    rule.field === 'communityRating' || rule.field === 'communityRatingCount'
      ? `${fieldLabel(rule.field)} (${communityRatingProviderLabel(rule)})`
      : fieldLabel(rule.field)
  const operator = operatorLabel(rule.operator)
  if (NO_VALUE_OPS.includes(rule.operator)) return { field, operator, value: null }
  if (rule.operator === 'withinLast') return { field, operator, value: `${rule.value} ${t('book.filter.unit.days')}` }
  if (rule.operator === 'moreThanAgo') return { field, operator, value: `${rule.value} ${t('book.filter.unit.daysAgo')}` }
  if (rule.field === 'fileSize') {
    const value = typeof rule.value === 'number' ? formatBytes(rule.value) : ''
    const valueTo = typeof rule.valueTo === 'number' ? formatBytes(rule.valueTo) : null
    return { field, operator, value: valueTo === null ? value : `${value} - ${valueTo}` }
  }
  if (isCawpileRuleField(rule.field)) {
    const value = cawpileValueLabel(rule.field, rule.value)
    return { field, operator, value: rule.valueTo === undefined ? value : `${value} - ${cawpileValueLabel(rule.field, rule.valueTo)}` }
  }
  const values = Array.isArray(rule.value) ? (rule.value as string[]) : null
  const val = values
    ? values
        .map((value) =>
          rule.field === 'authorGender' || rule.field === 'readStatus' || rule.field === 'requestedBy' ? filterValueLabel(rule.field, value) : value,
        )
        .join(', ')
    : String(rule.value ?? '')
  return { field, operator, value: rule.valueTo !== undefined ? `${val} - ${rule.valueTo}` : val }
}

/** A list value as people read it: read statuses by their translated names, formats by their codes. */
export function filterValueLabel(field: Rule['field'], value: string): string {
  if (field === 'requestedBy' && value === 'me') return t('book.filter.fields.requestedByMe')
  if (field === 'authorGender') return t(`author.gender.${value}`)
  if (field === 'readStatus') return readStatusLabel(value) ?? value
  if (field === 'format') return formatFilterValueLabel(value)
  if (field === 'cawpileKind' && isCawpileVariant(value)) return t(`cawpile.kind.${value}`)
  return value
}

/** A CAWPILE rule's value as it reads: the kind by name, the score with its one decimal ("7.0"), a slot as a number. */
function cawpileValueLabel(field: CawpileRuleField, value: unknown): string {
  if (field === 'cawpileKind') return typeof value === 'string' ? filterValueLabel(field, value) : String(value ?? '')
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value ?? '')
  return cawpileSlotOfField(field) ? formatNumber(value) : formatCawpileScore(value)
}

export function formatFilterValueLabel(value: string): string {
  return isReadAlongFormatKey(value) || value === PLAIN_EPUB_FILTER_FORMAT ? formatKeyName(value) : value.toUpperCase()
}

/**
 * The compact form a rule takes as a token in the browse search field. A single-value
 * "includes any of" reads as "is", read statuses use their translated names and formats
 * their codes; everything else matches `ruleToParts`.
 */
export function ruleToTokenParts(rule: Rule): { field: string; operator: string; value: string | null } {
  const parts = ruleToParts(rule)
  if (!Array.isArray(rule.value)) return parts
  const operator = singleValueOperator(rule, rule.value.length) ?? parts.operator
  const value = rule.field === 'format' ? (rule.value as string[]).map(formatFilterValueLabel).join(', ') : parts.value
  return { ...parts, operator, value }
}

/** "includes any of" one value reads as "is", and "excludes all of" one value as "is not". */
function singleValueOperator(rule: Rule, count: number): string | null {
  if (count !== 1) return null
  if (rule.operator === 'includesAny') return operatorLabel('eq')
  if (rule.operator === 'excludesAll') return operatorLabel('notEq')
  return null
}

/** A rule as one line of words, "Read Status is Reading", for lists of active filters and accessible names. */
export function ruleSentence(rule: Rule): string {
  const parts = ruleToTokenParts(rule)
  return [parts.field, parts.operator, parts.value].filter(Boolean).join(' ')
}

/** A group as the token that stands for it, "Any of 2 rules". */
export function groupLabel(group: GroupRule): string {
  return group.join === 'OR'
    ? t('components.browseHeader.tokens.anyOf', { count: group.rules.length })
    : t('components.browseHeader.tokens.allOf', { count: group.rules.length })
}
