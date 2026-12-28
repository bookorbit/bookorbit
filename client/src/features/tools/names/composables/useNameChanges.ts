import { ref, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import {
  NAMES_MAX_MERGE_GROUPS,
  NAMES_MAX_SPLITS,
  type EntityType,
  type KeptApartPair,
  type NameChangeResult,
  type NameDeleteRequest,
  type NameId,
  type NameMergeGroup,
  type NameRule,
  type NameSplitGroup,
  type NameSplitResult,
} from '@bookorbit/types'
import {
  NamesError,
  allowGenre,
  blockGenre,
  createNameRule,
  deleteNameRule,
  deleteNames,
  keepNamesApart,
  matchNamesAgain,
  mergeNames,
  renameName,
  setAuthorSortName,
  setRememberMerges,
  splitNames,
  undoNameChanges,
  updateNameRule,
} from '../../api/names'
import { chunk, pairsOf, type MergeName } from '../lib/groups'

export interface NamesNotice {
  id: number
  title: string
  detail: string[]
  undo: (() => Promise<void>) | null
}

export interface ChangeOptions {
  updateFiles?: boolean
  remember?: boolean
}

/** Every change the page can make: runs it, says what came of it, and offers to take it back. */
export function useNameChanges(refresh: () => Promise<void>) {
  const { t, te } = useI18n()
  const busy = ref(false)
  const notice = shallowRef<NamesNotice | null>(null)
  let lastNotice = 0

  function say(title: string, detail: string | string[], undo: NamesNotice['undo'] = null): void {
    notice.value = { id: ++lastNotice, title, detail: [detail].flat().filter(Boolean), undo }
  }

  function dismissNotice(): void {
    notice.value = null
  }

  function explain(error: unknown): string {
    const key = error instanceof NamesError && error.code ? `tools.names.errors.${error.code}` : ''
    return key && te(key, 'en') ? t(key) : t('tools.names.errors.unknown')
  }

  /** Answers whether it went through, so a dialog can stay open with what was typed when it did not. */
  async function run(action: () => Promise<void>): Promise<boolean> {
    if (busy.value) return false
    busy.value = true
    try {
      await action()
      return true
    } catch (error) {
      toast.error(explain(error))
      return false
    } finally {
      busy.value = false
    }
  }

  const skippedNote = (skipped: number): string => (skipped > 0 ? t('tools.names.notice.skipped', { count: skipped }) : '')
  const booksNote = (count: number): string => t('tools.names.notice.booksUpdated', { count })

  function takeBack(undoIds: string[], done: 'undone' | 'splitUndone'): NamesNotice['undo'] {
    if (undoIds.length === 0) return null
    return async () => {
      await run(async () => {
        const result = await undoNameChanges(undoIds)
        say(t(`tools.names.notice.${done}`), [
          t('tools.names.notice.restored', { names: result.restored, books: result.booksChanged }),
          skippedNote(result.skipped),
        ])
        await refresh()
      })
    }
  }

  async function merge(kind: EntityType, groups: NameMergeGroup[], options: ChangeOptions = {}): Promise<boolean> {
    return run(async () => {
      const results: NameChangeResult[] = []
      try {
        for (const part of chunk(groups, NAMES_MAX_MERGE_GROUPS)) results.push(await mergeNames(kind, { groups: part, ...options }))
      } finally {
        // A later part can fail after an earlier one went through, and that one still needs its way back.
        if (results.length > 0) {
          const sum = (pick: (result: NameChangeResult) => number) => results.reduce((total, result) => total + pick(result), 0)
          const kept = results[0]!.kept[0]?.name ?? ''
          say(
            groups.length === 1
              ? t('tools.names.notice.mergedInto', { name: kept })
              : t('tools.names.notice.merged', { count: sum((r) => r.groups) }),
            [
              t('tools.names.notice.mergeDetail', { names: sum((r) => r.namesGone), books: sum((r) => r.booksChanged) }),
              skippedNote(sum((r) => r.skipped)),
            ],
            takeBack(
              results.flatMap((result) => (result.undoId ? [result.undoId] : [])),
              'undone',
            ),
          )
          await refresh()
        }
      }
    })
  }

  function rename(kind: EntityType, id: NameId, name: string, updateFiles: boolean): Promise<boolean> {
    return run(async () => {
      const result = await renameName(kind, id, name, updateFiles)
      const kept = result.kept[0]?.name ?? name
      if (result.undoId) {
        say(
          t('tools.names.notice.mergedInto', { name: kept }),
          t('tools.names.notice.mergeDetail', { names: result.namesGone, books: result.booksChanged }),
          takeBack([result.undoId], 'undone'),
        )
      } else {
        say(t('tools.names.notice.renamed', { name: kept }), booksNote(result.booksChanged))
      }
      await refresh()
    })
  }

  function setSortName(id: number, name: string, sortName: string | null): Promise<boolean> {
    return run(async () => {
      await setAuthorSortName(id, sortName)
      say(
        sortName ? t('tools.names.notice.sortNameSet') : t('tools.names.notice.sortNameCleared'),
        sortName ? t('tools.names.notice.sortNameDetail', { name, sortName }) : name,
      )
      await refresh()
    })
  }

  function splitTitle(asked: number, results: NameSplitResult[]): string {
    if (asked > 1) return t('tools.names.notice.splitMany', { count: results.reduce((total, result) => total + result.splits, 0) })
    const names = results[0]!.names
    return names.length === 1 ? t('tools.names.notice.renamed', { name: names[0]!.name }) : t('tools.names.notice.split', { count: names.length })
  }

  function split(kind: EntityType, splits: NameSplitGroup[], options: ChangeOptions): Promise<boolean> {
    return run(async () => {
      const results: NameSplitResult[] = []
      try {
        for (const part of chunk(splits, NAMES_MAX_SPLITS)) results.push(await splitNames(kind, { splits: part, ...options }))
      } finally {
        if (results.length > 0) {
          const sum = (pick: (result: NameSplitResult) => number) => results.reduce((total, result) => total + pick(result), 0)
          say(
            splitTitle(splits.length, results),
            [booksNote(sum((result) => result.booksChanged)), skippedNote(sum((result) => result.skipped))],
            takeBack(
              results.flatMap((result) => (result.undoId ? [result.undoId] : [])),
              'splitUndone',
            ),
          )
          await refresh()
        }
      }
    })
  }

  function remove(kind: EntityType, request: NameDeleteRequest): Promise<boolean> {
    return run(async () => {
      const result = await deleteNames(kind, request)
      say(t(result.blocked > 0 ? 'tools.names.notice.deletedAndBlocked' : 'tools.names.notice.deleted', { count: result.deleted }), [
        booksNote(result.booksChanged),
        skippedNote(result.skipped),
      ])
      await refresh()
    })
  }

  function keepApart(kind: EntityType, groups: MergeName[][]): Promise<boolean> {
    return run(async () => {
      const pairs = groups.flatMap(pairsOf)
      for (const part of chunk(pairs, 100)) await keepNamesApart(kind, part)
      say(t('tools.names.notice.keptApart'), t('tools.names.notice.keptApartDetail', { count: pairs.length }), async () => {
        await run(async () => {
          for (const { a, b } of pairs) await matchNamesAgain(kind, a, b)
          dismissNotice()
          await refresh()
        })
      })
      await refresh()
    })
  }

  function matchAgain(pair: KeptApartPair): Promise<boolean> {
    return run(async () => {
      await matchNamesAgain(pair.kind, pair.idA, pair.idB)
      say(t('tools.names.notice.matchAgain'), t('tools.names.notice.pair', { first: pair.nameA, second: pair.nameB }), async () => {
        await run(async () => {
          await keepNamesApart(pair.kind, [{ a: pair.idA, b: pair.idB }])
          dismissNotice()
          await refresh()
        })
      })
      await refresh()
    })
  }

  function saveRule(rule: { id: number | null; kind: EntityType; from: string; to: string[] }): Promise<boolean> {
    return run(async () => {
      // The server follows on to where a name leads by now, so its answer says what was saved.
      const saved = rule.id === null ? await createNameRule(rule.kind, rule.from, rule.to) : await updateNameRule(rule.id, rule.from, rule.to)
      say(t('tools.names.notice.ruleSaved'), t('tools.names.notice.ruleDetail', { from: saved.from, to: saved.to.join(', ') }))
      await refresh()
    })
  }

  function forgetRule(rule: NameRule): Promise<boolean> {
    return run(async () => {
      await deleteNameRule(rule.id)
      say(t('tools.names.notice.ruleForgotten'), t('tools.names.notice.ruleGone', { from: rule.from }), async () => {
        await run(async () => {
          await createNameRule(rule.kind, rule.from, rule.to, rule.createdAt)
          dismissNotice()
          await refresh()
        })
      })
      await refresh()
    })
  }

  function remember(on: boolean): Promise<boolean> {
    return run(() => setRememberMerges(on))
  }

  function block(name: string): Promise<boolean> {
    return run(async () => {
      const result = await blockGenre(name)
      say(t('tools.names.notice.blocked', { name }), booksNote(result.booksChanged))
      await refresh()
    })
  }

  function allow(name: string): Promise<boolean> {
    return run(async () => {
      await allowGenre(name)
      say(t('tools.names.notice.allowed', { name }), t('tools.names.notice.allowedDetail'))
      await refresh()
    })
  }

  return {
    busy,
    notice,
    dismissNotice,
    merge,
    rename,
    setSortName,
    split,
    remove,
    keepApart,
    matchAgain,
    saveRule,
    forgetRule,
    remember,
    block,
    allow,
  }
}
