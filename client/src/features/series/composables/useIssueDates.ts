import { computed, shallowRef } from 'vue'
import {
  type IssueDate,
  type IssueDateEdit,
  type IssueDateQuestion,
  type IssueDateRow,
  type IssueDateScope,
  type IssueNameAnswer,
  type IssueNaming,
  ISSUE_DATE_EDIT_LIMIT,
  type UpdateIssueDatesResult,
} from '@bookorbit/types'
import { ApiError } from '@/lib/api-json'
import { updateIssueDates } from '../api/series'
import { issueDateAfter, type IssueInterval } from '../lib/issue-date-fill'
import {
  fieldsWithAnswers,
  fieldsWithDraft,
  type IssueDraft,
  type IssueFields,
  type IssueNumbers,
  NO_NUMBER,
  sameNumbers,
  storedFields,
  toIssueEdit,
  type TypedField,
  waitsForAnswer,
  withSavedAnswers,
  withSavedEdit,
} from '../lib/issue-date-edits'
import { sameIssueDate } from '../lib/issue-date-input'
import { useIssueDateRows } from './useIssueDateRows'

/** Rows above a selection that say how often the magazine comes out. */
const NEARBY_ROWS = 100

type DraftPatch = { date?: TypedField<IssueDate>; number?: TypedField<IssueNumbers>; label?: string; special?: boolean }

/** A date a fill put in, and what was typed there before. */
type FilledDate = { before: TypedField<IssueDate> | undefined; after: TypedField<IssueDate> }

/** A stretch of work over many rows: what it does and how far it is. */
export type IssueDatesWork = { kind: 'loading' | 'saving'; done: number; total: number }

export type IssueDatesFailure = 'load' | 'save' | 'gone'

export type IssueDatesChanges = {
  /** Issues that get a date, by an answer or by hand. */
  dated: number
  /** Issues changed in some other way. */
  others: number
  /** Issues left without a date once this is saved. */
  undated: number
  /** Books with a text no one can read. */
  unreadable: number[]
  /** An answer dates more issues than were counted. */
  isMinimum: boolean
}

/** The state of the issue dates window. Nothing reaches the server before `save`. */
export function useIssueDates() {
  const list = useIssueDateRows()
  /** The answers picked here, only where they differ from the stored one. */
  const picks = shallowRef<IssueNaming>({})
  /** Stored answers someone wants to change and has not answered again. */
  const reopened = shallowRef<ReadonlySet<IssueDateQuestion['shape']>>(new Set())
  const drafts = new Map<number, IssueDraft>()
  const draftVersion = shallowRef(0)
  /** With `all` set, `ids` are the issues left out. */
  const selection = shallowRef<{ all: boolean; ids: ReadonlySet<number> }>({ all: false, ids: new Set() })
  const work = shallowRef<IssueDatesWork | null>(null)
  const failure = shallowRef<IssueDatesFailure | null>(null)
  const lastFill = shallowRef<Map<number, FilledDate> | null>(null)

  let seriesId = 0
  let saved: UpdateIssueDatesResult | null = null
  let anchor: number | null = null
  let stopRequested = false
  let session = 0

  function edited() {
    draftVersion.value++
  }

  function fieldsOf(row: IssueDateRow): IssueFields {
    void draftVersion.value
    return fieldsWithDraft(fieldsWithAnswers(row, picks.value), drafts.get(row.bookId))
  }

  function draftOf(bookId: number): IssueDraft | undefined {
    void draftVersion.value
    return drafts.get(bookId)
  }

  // ── Answers ──────────────────────────────────────────────────────────────────

  function answer(shape: IssueDateQuestion['shape'], value: IssueNameAnswer) {
    const stored = list.questions.value.find((question) => question.shape === shape)?.answer
    const { [shape]: _, ...others } = picks.value
    picks.value = value === stored ? others : { ...others, [shape]: value }
    reopened.value = new Set([...reopened.value].filter((open) => open !== shape))
    lastFill.value = null
  }

  function reopen(shape: IssueDateQuestion['shape']) {
    const { [shape]: _, ...others } = picks.value
    picks.value = others
    reopened.value = new Set([...reopened.value, shape])
    lastFill.value = null
  }

  /** The answer a question shows: the one picked here, the stored one, or none while it is open. */
  function answerOf({ shape, answer: stored }: IssueDateQuestion): IssueNameAnswer | null {
    return picks.value[shape] ?? (reopened.value.has(shape) ? null : stored)
  }

  // ── Edits ────────────────────────────────────────────────────────────────────

  /** Changes one issue. A field set back to what it was without the edit is no edit any more. */
  function edit(row: IssueDateRow, patch: DraftPatch) {
    const draft: IssueDraft = { ...drafts.get(row.bookId), row, ...patch }
    const fields = fieldsWithAnswers(row, picks.value)
    if (draft.date && !draft.date.problem && sameIssueDate(draft.date.value, fields.date)) delete draft.date
    if (draft.number && !draft.number.problem && sameNumbers(draft.number.value ?? NO_NUMBER, fields)) delete draft.number
    if (draft.special === fields.special) delete draft.special
    if (draft.label !== undefined && draft.label.trim() === (fields.label ?? '')) delete draft.label
    store(row.bookId, draft)
    edited()
  }

  function store(bookId: number, draft: IssueDraft) {
    const isEmpty = draft.date === undefined && draft.number === undefined && draft.label === undefined && draft.special === undefined
    if (isEmpty) drafts.delete(bookId)
    else drafts.set(bookId, draft)
  }

  /** Puts a field back to the draft it had, or to none, when typing in it is called off. */
  function restore(row: IssueDateRow, field: 'date' | 'number' | 'label', before: IssueDraft | undefined) {
    store(row.bookId, { ...drafts.get(row.bookId), row, [field]: before?.[field] })
    edited()
  }

  const changes = computed<IssueDatesChanges>(() => {
    void draftVersion.value
    const answered = list.questions.value.filter(({ shape }) => picks.value[shape] !== undefined)
    const open = new Set(answered.filter((question) => question.answer === null).map(({ shape }) => shape))
    let dated = answered.reduce((sum, question) => sum + (question.answer === null ? question.count : 0), 0)
    let undated = list.undatedCount.value - dated
    let others = 0
    const unreadable: number[] = []
    for (const draft of drafts.values()) {
      if (draft.date?.problem || draft.number?.problem) unreadable.push(draft.row.bookId)
      const stored = storedFields(draft.row)
      const byAnswer = fieldsWithAnswers(draft.row, picks.value)
      const after = fieldsWithDraft(byAnswer, draft)
      const counted = waitsForAnswer(draft.row) && open.has(draft.row.twoWay!.shape) && byAnswer.date !== null
      const getsDate = after.date !== null && !sameIssueDate(after.date, stored.date)
      if (getsDate !== counted) dated += getsDate ? 1 : -1
      if (stored.date === null && (after.date === null) === counted) undated += counted ? 1 : -1
      if (stored.date !== null && after.date === null) undated += 1
      if (!getsDate && toIssueEdit(draft, picks.value)) others += 1
    }
    return { dated, others, undated: Math.max(0, undated), unreadable, isMinimum: answered.some((question) => question.countIsMinimum) }
  })

  const isDirty = computed(() => {
    const { dated, others, unreadable } = changes.value
    return dated > 0 || others > 0 || unreadable.length > 0 || Object.keys(picks.value).length > 0
  })

  const canSave = computed(() => isDirty.value && changes.value.unreadable.length === 0 && work.value === null)

  // ── Selection ────────────────────────────────────────────────────────────────

  const selectedCount = computed(() => {
    const { all, ids } = selection.value
    return all ? Math.max(0, list.total.value - ids.size) : ids.size
  })

  function isSelected(bookId: number): boolean {
    const { all, ids } = selection.value
    return all !== ids.has(bookId)
  }

  function setSelection(next: { all: boolean; ids: ReadonlySet<number> }) {
    selection.value = next
    lastFill.value = null
  }

  function clearSelection() {
    anchor = null
    setSelection({ all: false, ids: new Set() })
  }

  /** The box in the header: everything in this list, loaded or not, or nothing again. */
  function toggleAll() {
    if (selectedCount.value > 0) clearSelection()
    else setSelection({ all: true, ids: new Set() })
  }

  /** Selects one row, or with `extend` every row since the last one that was clicked. */
  async function toggle(index: number, row: IssueDateRow, extend = false) {
    const select = !isSelected(row.bookId)
    const from = extend ? anchor : null
    anchor = index
    const rows = from === null ? [row] : await loadedBetween(Math.min(from, index), Math.max(from, index))
    if (!rows) return
    const { all, ids } = selection.value
    const next = new Set(ids)
    for (const { bookId } of rows) {
      if (select !== all) next.add(bookId)
      else next.delete(bookId)
    }
    setSelection({ all, ids: next })
  }

  async function loadedBetween(from: number, to: number): Promise<IssueDateRow[] | null> {
    const loaded = await whileLoading((onProgress) => list.loadRange(from, to, onProgress))
    if (!loaded) return null
    return Array.from({ length: to - from + 1 }, (_, offset) => list.rowAt(from + offset)).filter((row) => row !== undefined)
  }

  /** Runs a load of many pages with its progress. False when it failed or the window moved on. */
  async function whileLoading(load: (onProgress: (done: number) => void) => Promise<void>): Promise<boolean> {
    if (work.value) return false
    const started = session
    const total = list.total.value
    work.value = { kind: 'loading', done: 0, total }
    failure.value = null
    try {
      await load((done) => {
        if (started === session) work.value = { kind: 'loading', done, total }
      })
      return started === session
    } catch {
      if (started === session) failure.value = 'load'
      return false
    } finally {
      if (started === session) work.value = null
    }
  }

  /** The selected rows in the order the list shows them, after loading the ones nobody has scrolled to. */
  async function selectedRows(): Promise<IssueDateRow[] | null> {
    if (selection.value.all && !(await whileLoading(list.loadAll))) return null
    return list.loadedRows().flatMap(([, row]) => (isSelected(row.bookId) ? [row] : []))
  }

  // ── Filling ──────────────────────────────────────────────────────────────────

  /**
   * Dates the selected issues one interval apart, in the order shown. A locked issue keeps its date and
   * its place in the order, so the ones after it are not moved forward.
   */
  async function fillDates(start: IssueDate, interval: IssueInterval) {
    const rows = await selectedRows()
    if (!rows) return
    const steps = new Map<number, FilledDate>()
    rows.forEach((row, index) => {
      const value = issueDateAfter(start, interval, index)
      if (row.dateLocked || !value) return
      const draft = drafts.get(row.bookId)
      const after: FilledDate['after'] = { text: null, value, problem: null }
      drafts.set(row.bookId, { ...draft, row, date: after })
      steps.set(row.bookId, { before: draft?.date, after })
    })
    lastFill.value = steps
    edited()
  }

  /** Takes the last fill back, but not a date typed over it since. */
  function undoFill() {
    for (const [bookId, { before, after }] of lastFill.value ?? []) {
      const draft = drafts.get(bookId)
      if (draft?.date !== after) continue
      store(bookId, { ...draft, date: before })
    }
    lastFill.value = null
    edited()
  }

  /** Offers the fill again instead of taking the last one back, once its start or interval is another. */
  function forgetFill() {
    lastFill.value = null
  }

  /** What the window guesses the start of a fill from: the first selected issue's own date and the dates listed just before it. */
  function aroundSelection(): { own: IssueDate | null; before: IssueDate[] } {
    const rows = list.loadedRows()
    const first = rows.findIndex(([, row]) => isSelected(row.bookId))
    if (first < 0) return { own: null, before: [] }
    return {
      own: fieldsOf(rows[first]![1]).date,
      before: rows.slice(Math.max(0, first - NEARBY_ROWS), first).flatMap(([, row]) => fieldsOf(row).date ?? []),
    }
  }

  // ── Dates read from names but never applied ──────────────────────────────────

  function offersDate(row: IssueDateRow): boolean {
    return Boolean(row.suggestion?.date) && !row.dateLocked && fieldsOf(row).date === null && draftOf(row.bookId)?.date === undefined
  }

  function acceptSuggestion(row: IssueDateRow) {
    const { suggestion } = row
    if (!suggestion?.date) return
    const fields = fieldsOf(row)
    const { date, number, numberEnd, label, special } = suggestion
    edit(row, {
      date: { text: null, value: date, problem: null },
      ...(number !== null && fields.number === null && !row.numberLocked
        ? { number: { text: null, value: { number, numberEnd }, problem: null } }
        : {}),
      ...(label && !fields.label ? { label } : {}),
      ...(special ? { special } : {}),
    })
  }

  /** How many loaded rows offer a date, and whether that is all there are. */
  const offered = computed(() => {
    void list.version.value
    const rows = list.scope.value === 'undated' ? list.loadedRows() : []
    return { count: rows.filter(([, row]) => offersDate(row)).length, complete: rows.length === list.total.value }
  })

  async function acceptAllSuggestions() {
    if (!offered.value.complete && !(await whileLoading(list.loadAll))) return
    for (const [, row] of list.loadedRows()) if (offersDate(row)) acceptSuggestion(row)
  }

  // ── Saving ───────────────────────────────────────────────────────────────────

  function add(total: UpdateIssueDatesResult | null, part: UpdateIssueDatesResult): UpdateIssueDatesResult {
    if (!total) return part
    return { updated: total.updated + part.updated, skippedLocked: total.skippedLocked + part.skippedLocked, undatedCount: part.undatedCount }
  }

  /** What the server now holds leaves the drafts, so a retry sends only the rest. */
  function keepSaved(edits: readonly IssueDateEdit[], answers: IssueNaming) {
    const byBook = new Map(edits.map((edit) => [edit.bookId, edit]))
    const change = (row: IssueDateRow) => {
      const edit = byBook.get(row.bookId)
      const answered = withSavedAnswers(row, answers)
      return edit ? withSavedEdit(answered, edit) : answered
    }
    for (const bookId of byBook.keys()) drafts.delete(bookId)
    for (const draft of drafts.values()) draft.row = change(draft.row)
    list.update(change)
    list.questions.value = list.questions.value.map((question) => {
      const given = answers[question.shape]
      return given ? { ...question, answer: given, count: 0 } : question
    })
    picks.value = Object.fromEntries(Object.entries(picks.value).filter(([shape]) => !(shape in answers)))
    edited()
  }

  /**
   * Sends the answers and every edit, at most {@link ISSUE_DATE_EDIT_LIMIT} edits a request. Returns the
   * sum once all of it is stored. After a failure or a stop everything not stored yet is still there.
   */
  async function save(): Promise<UpdateIssueDatesResult | null> {
    if (!canSave.value) return null
    const started = session
    const edits = [...drafts.values()].flatMap((draft) => toIssueEdit(draft, picks.value) ?? [])
    const answers = picks.value
    stopRequested = false
    failure.value = null
    lastFill.value = null
    work.value = { kind: 'saving', done: 0, total: edits.length }
    try {
      for (let at = 0; at === 0 || at < edits.length; at += ISSUE_DATE_EDIT_LIMIT) {
        const batch = edits.slice(at, at + ISSUE_DATE_EDIT_LIMIT)
        const answersNow = at === 0 ? answers : {}
        const result = await updateIssueDates(seriesId, {
          ...(Object.keys(answersNow).length > 0 ? { answers: answersNow } : {}),
          ...(batch.length > 0 ? { edits: batch } : {}),
        })
        saved = add(saved, result)
        if (started !== session) return null
        keepSaved(batch, answersNow)
        list.undatedCount.value = result.undatedCount
        work.value = { kind: 'saving', done: at + batch.length, total: edits.length }
        if (stopRequested && at + batch.length < edits.length) return null
      }
      return saved
    } catch (error) {
      if (started === session) failure.value = error instanceof ApiError && error.status === 404 ? 'gone' : 'save'
      return null
    } finally {
      if (started === session) work.value = null
    }
  }

  function stopSaving() {
    stopRequested = true
  }

  /**
   * Loads the list again after some of its issues left the magazine, and drops the edits of those.
   * Returns how many went, or null when the list could not be loaded.
   */
  async function reloadAfterLoss(): Promise<number | null> {
    const scope = list.scope.value
    failure.value = null
    list.scope.value = 'all'
    await list.start(seriesId, libraryId, true)
    if (!list.ready.value || !(await whileLoading(list.loadAll))) return null
    const rows = new Map(list.loadedRows().map(([, row]) => [row.bookId, row]))
    let lost = 0
    for (const [bookId, draft] of drafts) {
      const row = rows.get(bookId)
      if (row) draft.row = row
      else if (drafts.delete(bookId)) lost++
    }
    clearSelection()
    edited()
    await list.show(scope)
    return lost
  }

  // ── The window ───────────────────────────────────────────────────────────────

  let libraryId: number | null = null

  function reset() {
    session++
    drafts.clear()
    picks.value = {}
    reopened.value = new Set()
    work.value = null
    failure.value = null
    saved = null
    clearSelection()
    edited()
  }

  async function open(series: number, library: number | null) {
    reset()
    seriesId = series
    libraryId = library
    await list.start(series, library)
  }

  /** Ends the window. Returns what was stored before a failure or a stop, which the page still has to show. */
  function close(): UpdateIssueDatesResult | null {
    const stored = saved
    reset()
    list.stop()
    return stored
  }

  async function show(scope: IssueDateScope) {
    clearSelection()
    await list.show(scope)
  }

  return {
    ...list,
    open,
    close,
    show,
    picks,
    answer,
    reopen,
    answerOf,
    fieldsOf,
    draftOf,
    edit,
    restore,
    changes,
    isDirty,
    canSave,
    selection,
    selectedCount,
    isSelected,
    toggle,
    toggleAll,
    clearSelection,
    fillDates,
    undoFill,
    forgetFill,
    lastFill,
    aroundSelection,
    offersDate,
    acceptSuggestion,
    offered,
    acceptAllSuggestions,
    work,
    failure,
    save,
    stopSaving,
    reloadAfterLoss,
    retry: () => list.start(seriesId, libraryId),
  }
}

export type IssueDatesModel = ReturnType<typeof useIssueDates>
