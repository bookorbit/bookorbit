import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MetadataProviderKey, type BookDetail } from '@bookorbit/types'
import { normalizeSeriesMemberships, useMetadataEditor } from '../useMetadataEditor'

const apiMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

function makeBook(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: 1,
    libraryId: 1,
    libraryName: 'Test Library',
    status: 'present',
    folderPath: '/books',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    title: 'Test Book',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: null,
    coverMedia: [],
    covers: { ebook: null, audio: null },
    coverVersion: 'legacy:2024-01-01T00:00:00.000Z',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [],
    genres: [],
    tags: [],
    files: [
      {
        id: 11,
        format: 'epub',
        role: 'primary',
        sizeBytes: 10,
        absolutePath: '/books/test.epub',
        createdAt: '2026-01-01T00:00:00.000Z',
        filename: 'test.epub',
        durationSeconds: null,
      },
    ],
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    readAloudSync: {
      mode: 'auto',
      state: 'unavailable',
      unavailableReason: 'no_media_overlay_epub',
      overlayFileId: null,
      audioDurationSeconds: null,
      overlayDurationSeconds: null,
      durationDifferenceSeconds: null,
      durationDifferenceRatio: null,
      koreaderDownloadAvailable: false,
    },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
    ...overrides,
  }
}

describe('useMetadataEditor', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('previews a new automatic Sort Title without submitting an override on a normal save', async () => {
    const book = makeBook({ title: 'The Hobbit', sortTitle: 'Hobbit, The', sortTitleSource: 'auto', sortTitleLanguage: 'en' })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { load, form, sortTitle, save } = useMetadataEditor()
    load(book)
    form.title = 'The Return'
    expect(sortTitle.value).toEqual({ text: 'Return, The', source: 'auto', language: 'en' })
    await save(book.id, [])

    expect(JSON.parse(String(apiMock.mock.calls[0]?.[1]?.body)).metadata).toEqual({ title: 'The Return' })
  })

  it('submits an explicit reset as null and previews the automatic name', async () => {
    const book = makeBook({ title: 'The Hobbit', sortTitle: 'Middle-earth 1', sortTitleSource: 'manual' })
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, sortTitle: 'Hobbit, The', sortTitleSource: 'auto' }) })

    const { load, resetSortTitle, sortTitle, save, isDirty } = useMetadataEditor()
    load(book)
    resetSortTitle()
    expect(sortTitle.value).toEqual({ text: 'Hobbit, The', source: 'auto', language: 'en' })
    expect(isDirty.value).toBe(true)
    await save(book.id, [])

    expect(apiMock.mock.calls[0]?.[0]).toBe('/api/v1/books/1/metadata-and-locks')
    expect(JSON.parse(String(apiMock.mock.calls[0]?.[1]?.body)).metadata).toEqual({ sortTitle: null })
    expect(isDirty.value).toBe(false)
  })

  it('omits audioMetadata when book has no audio files', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { load, save } = useMetadataEditor()
    load(book)
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const { metadata } = JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }
    expect(metadata.audioMetadata).toBeUndefined()
  })

  it('includes audioMetadata when book has audio files', async () => {
    const book = makeBook({
      files: [
        {
          id: 12,
          format: 'm4b',
          role: 'primary',
          sizeBytes: 10,
          absolutePath: '/books/test.m4b',
          createdAt: '2026-01-01T00:00:00.000Z',
          filename: 'test.m4b',
          durationSeconds: 3600,
        },
      ],
      audioMetadata: {
        narrators: [{ id: 2, name: 'Narrator One', sortName: null, displayOrder: 0 }],
        durationSeconds: 3600,
        abridged: false,
        chapters: null,
      },
    })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.narrators = ['Narrator Two']
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const payload = JSON.parse(String(req.body)) as {
      metadata: { audioMetadata?: { narrators?: string[]; durationSeconds?: number | null; abridged?: boolean } }
    }
    expect(payload.metadata.audioMetadata).toEqual({
      narrators: ['Narrator Two'],
    })
  })

  it('edits narrators but not duration or abridged on a read-along EPUB with no audio files', async () => {
    const book = makeBook({
      files: [
        {
          id: 11,
          format: 'epub',
          role: 'primary',
          sizeBytes: 10,
          absolutePath: '/books/test.epub',
          createdAt: '2026-01-01T00:00:00.000Z',
          filename: 'test.epub',
          durationSeconds: null,
          mediaOverlay: { available: true, durationSeconds: 3600 },
        },
      ],
    })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, includeAudioMetadata, includeNarrators, load, save } = useMetadataEditor()
    load(book)
    expect(includeNarrators.value).toBe(true)
    expect(includeAudioMetadata.value).toBe(false)

    form.narrators = ['Narrator One']
    form.durationSeconds = 3600
    form.abridged = true
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const payload = JSON.parse(String(req.body)) as { metadata: { audioMetadata?: Record<string, unknown> } }
    expect(payload.metadata.audioMetadata).toEqual({ narrators: ['Narrator One'] })
  })

  it('keeps narrators editable on a plain EPUB that already has them', () => {
    const book = makeBook({
      audioMetadata: {
        narrators: [{ id: 2, name: 'Narrator One', sortName: null, displayOrder: 0 }],
        durationSeconds: null,
        abridged: false,
        chapters: null,
      },
    })

    const { form, includeAudioMetadata, includeNarrators, load } = useMetadataEditor()
    load(book)

    expect(form.narrators).toEqual(['Narrator One'])
    expect(includeNarrators.value).toBe(true)
    expect(includeAudioMetadata.value).toBe(false)
  })

  it('leaves narrators out for a plain EPUB without any', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, includeNarrators, load, save } = useMetadataEditor()
    load(book)
    expect(includeNarrators.value).toBe(false)

    form.narrators = ['Narrator One']
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const { metadata } = JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }
    expect(metadata.audioMetadata).toBeUndefined()
  })

  it('sends only changed fields in the metadata payload', async () => {
    const book = makeBook({ title: 'Original Title', publisher: 'Original Publisher' })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.publisher = 'Updated Publisher'
    await save(book.id, [])

    const [url, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/books/1/metadata-and-locks?syncFileWrite=true')
    const payload = JSON.parse(String(req.body)) as Record<string, unknown>
    expect(payload).toEqual({
      metadata: { publisher: 'Updated Publisher' },
      lockedFields: [],
    })
  })

  describe('series unit', () => {
    const memberships = [
      {
        seriesId: 7,
        seriesName: 'Harbor of Lanterns',
        seriesIndex: '87',
        unit: 'chapter' as const,
        volumeIndex: '9',
        displayOrder: 0,
        expectedBookCount: null,
      },
      { seriesId: 8, seriesName: 'Lantern Tales', seriesIndex: '2', unit: null, volumeIndex: null, displayOrder: 1, expectedBookCount: 4 },
    ]

    async function savedMemberships(edit: (form: ReturnType<typeof useMetadataEditor>['form']) => void) {
      const book = makeBook({ seriesName: 'Harbor of Lanterns', seriesIndex: '87', seriesMemberships: memberships })
      apiMock.mockResolvedValue({ ok: true, json: async () => book })
      const editor = useMetadataEditor()
      editor.load(book)
      edit(editor.form)
      await editor.save(book.id, [])
      const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
      return (JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }).metadata.seriesMemberships
    }

    it('loads each membership with its unit', () => {
      const editor = useMetadataEditor()
      editor.load(makeBook({ seriesName: 'Harbor of Lanterns', seriesIndex: '87', seriesMemberships: memberships }))

      expect(editor.form.seriesMemberships.map((membership) => membership.unit)).toEqual(['chapter', null])
    })

    it('sends a changed unit with every membership, keeping the unchanged ones', async () => {
      const sent = await savedMemberships((form) => {
        form.seriesMemberships = form.seriesMemberships.map((membership, index) => (index === 1 ? { ...membership, unit: 'volume' } : membership))
      })

      expect(sent).toEqual([
        { seriesName: 'Harbor of Lanterns', seriesIndex: '87', expectedBookCount: null, unit: 'chapter', volumeIndex: '9' },
        { seriesName: 'Lantern Tales', seriesIndex: '2', expectedBookCount: 4, unit: 'volume', volumeIndex: null },
      ])
    })

    it('sends null to clear a unit', async () => {
      const sent = await savedMemberships((form) => {
        form.seriesMemberships = form.seriesMemberships.map((membership, index) => (index === 0 ? { ...membership, unit: null } : membership))
      })

      expect(sent).toEqual([
        { seriesName: 'Harbor of Lanterns', seriesIndex: '87', expectedBookCount: null, unit: null, volumeIndex: null },
        { seriesName: 'Lantern Tales', seriesIndex: '2', expectedBookCount: 4, unit: null, volumeIndex: null },
      ])
    })

    it('carries the unit when only the position changes', async () => {
      const sent = await savedMemberships((form) => {
        form.seriesMemberships = form.seriesMemberships.map((membership, index) => (index === 0 ? { ...membership, seriesIndex: '88' } : membership))
      })

      expect(sent).toEqual([
        { seriesName: 'Harbor of Lanterns', seriesIndex: '88', expectedBookCount: null, unit: 'chapter', volumeIndex: '9' },
        { seriesName: 'Lantern Tales', seriesIndex: '2', expectedBookCount: 4, unit: null, volumeIndex: null },
      ])
    })

    it('sends a changed volume number with the chapter it belongs to', async () => {
      const sent = await savedMemberships((form) => {
        form.seriesMemberships = form.seriesMemberships.map((membership, index) => (index === 0 ? { ...membership, volumeIndex: '10' } : membership))
      })

      expect(sent).toEqual([
        { seriesName: 'Harbor of Lanterns', seriesIndex: '87', expectedBookCount: null, unit: 'chapter', volumeIndex: '10' },
        { seriesName: 'Lantern Tales', seriesIndex: '2', expectedBookCount: 4, unit: null, volumeIndex: null },
      ])
    })

    it('sends no memberships when nothing about them changed', async () => {
      const sent = await savedMemberships((form) => {
        form.title = 'Embers'
      })

      expect(sent).toBeUndefined()
    })
  })

  describe('normalizeSeriesMemberships', () => {
    it('leaves out a unit nothing set, so bulk edit keeps each saved unit', () => {
      expect(normalizeSeriesMemberships([{ seriesName: ' Dune ', seriesIndex: '1', expectedBookCount: null }])).toEqual([
        { seriesName: 'Dune', seriesIndex: '1', expectedBookCount: null },
      ])
      expect(normalizeSeriesMemberships([{ seriesName: 'Dune', seriesIndex: '1', expectedBookCount: null, unit: null }])).toEqual([
        { seriesName: 'Dune', seriesIndex: '1', expectedBookCount: null, unit: null },
      ])
    })
  })

  it('loads and saves the edition name and first published year with their locks', async () => {
    const book = makeBook({ editionName: 'Full Cast', originalPublishedYear: null, publishedYear: 2019, publishedDate: '2019-05-01' })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    expect(form.editionName).toBe('Full Cast')
    expect(form.originalPublishedYear).toBeNull()
    form.editionName = '25th Anniversary'
    form.originalPublishedYear = 1965
    await save(book.id, ['editionName', 'originalPublishedYear'])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: { editionName: '25th Anniversary', originalPublishedYear: 1965 },
      lockedFields: ['editionName', 'originalPublishedYear'],
    })
  })

  it('reads a book from an older server without the edition fields as unset', () => {
    const { form, load, isDirty } = useMetadataEditor()
    load(makeBook())

    expect(form.editionName).toBeNull()
    expect(form.originalPublishedYear).toBeNull()
    expect(isDirty.value).toBe(false)
  })

  it('sends only changed custom metadata values in the metadata payload', async () => {
    const book = makeBook({
      customMetadata: [
        { fieldId: 7, key: 'original_title', label: 'Original Title', type: 'text', displayOrder: 0, value: null },
        { fieldId: 8, key: 'translated', label: 'Translated', type: 'boolean', displayOrder: 1, value: false },
      ],
    })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.customMetadata[0]!.value = 'Le Comte de Monte-Cristo'
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: {
        customMetadata: [{ fieldId: 7, value: 'Le Comte de Monte-Cristo' }],
      },
      lockedFields: [],
    })
  })

  it('sends changed community rating rows in the metadata payload', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.communityRatings = [
      { provider: MetadataProviderKey.HARDCOVER, rating: 4.2, ratingCount: 6, updatedAt: null },
      { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451, updatedAt: null },
    ]
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: {
        communityRatings: [
          { provider: MetadataProviderKey.HARDCOVER, rating: 4.2, ratingCount: 6 },
          { provider: MetadataProviderKey.AMAZON, rating: 4.8, ratingCount: 104451 },
        ],
      },
      lockedFields: [],
    })
  })

  it('returns the metadata save result from the API response', async () => {
    const book = makeBook({ title: 'Original Title' })
    apiMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        book: { ...book, title: 'Updated Title' },
        write: { status: 'success', fieldsWritten: ['title'], durationMs: 12 },
        libraryAutoWriteEnabled: true,
      }),
    })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.title = 'Updated Title'
    const result = await save(book.id, [])

    expect(result).toEqual({
      book: { ...book, title: 'Updated Title' },
      write: { status: 'success', fieldsWritten: ['title'], durationMs: 12 },
      libraryAutoWriteEnabled: true,
    })
  })

  it('keeps changes made during an in-flight save dirty', async () => {
    const book = makeBook({ title: 'Original Title', publisher: 'Original Publisher' })
    let resolveRequest!: (response: { ok: true; json: () => Promise<BookDetail> }) => void
    apiMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve
        }),
    )

    const { form, isDirty, load, save } = useMetadataEditor()
    load(book)
    form.title = 'Submitted Title'
    const savePromise = save(book.id, [])

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1))
    form.publisher = 'Changed During Save'
    resolveRequest({ ok: true, json: async () => ({ ...book, title: 'Submitted Title' }) })

    await expect(savePromise).resolves.not.toBeNull()
    expect(form.publisher).toBe('Changed During Save')
    expect(isDirty.value).toBe(true)

    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, title: 'Submitted Title', publisher: 'Changed During Save' }) })
    await save(book.id, [])
    const [, secondRequest] = apiMock.mock.calls[1] as [string, RequestInit]
    expect(JSON.parse(String(secondRequest.body))).toEqual({
      metadata: { publisher: 'Changed During Save' },
      lockedFields: [],
    })
  })

  it('keeps auto-filled form values visible when stale book props arrive during save', async () => {
    const book = makeBook({ publisher: 'Original Publisher' })
    const savedBook = makeBook({ publisher: 'Auto-filled Publisher' })
    let resolveRequest!: (response: { ok: true; json: () => Promise<BookDetail> }) => void
    apiMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve
        }),
    )

    const { form, load, save, syncFromBook } = useMetadataEditor()
    load(book)
    form.publisher = 'Auto-filled Publisher'
    const savePromise = save(book.id, [])

    await vi.waitFor(() => expect(apiMock).toHaveBeenCalledTimes(1))
    expect(syncFromBook({ ...book, updatedAt: '2026-07-22T01:00:00.000Z' })).toBe(false)
    expect(form.publisher).toBe('Auto-filled Publisher')

    resolveRequest({ ok: true, json: async () => savedBook })
    await expect(savePromise).resolves.not.toBeNull()
    expect(syncFromBook(savedBook)).toBe(true)
    expect(form.publisher).toBe('Auto-filled Publisher')
  })

  it('saves changed metadata and final locks through the atomic endpoint', async () => {
    const book = makeBook({ providerIds: { goodreads: null } })
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, lockedFields: ['goodreadsId'] }) })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.goodreadsId = 'manual-goodreads-id'
    await save(book.id, ['goodreadsId'])

    const [url, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/books/1/metadata-and-locks?syncFileWrite=true')
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: { goodreadsId: 'manual-goodreads-id' },
      lockedFields: ['goodreadsId'],
    })
  })

  it('loads and saves Kobo provider IDs', async () => {
    const book = makeBook({ providerIds: { kobo: 'old-kobo-id' } })
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, providerIds: { kobo: 'new-kobo-id' } }) })

    const { form, load, save } = useMetadataEditor()
    load(book)
    expect(form.koboId).toBe('old-kobo-id')

    form.koboId = 'new-kobo-id'
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: { koboId: 'new-kobo-id' },
      lockedFields: [],
    })
  })

  it('loads and saves Libro.fm provider IDs', async () => {
    const book = makeBook({ providerIds: { librofm: '9781111111111' } })
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, providerIds: { librofm: '9782222222222' } }) })

    const { form, load, save } = useMetadataEditor()
    load(book)
    expect(form.librofmId).toBe('9781111111111')

    form.librofmId = '9782222222222'
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: { librofmId: '9782222222222' },
      lockedFields: [],
    })
  })

  it('loads and saves Hardcover edition IDs separately from Hardcover book IDs', async () => {
    const book = makeBook({ providerIds: { hardcover: 'old-book-slug' }, hardcoverEditionId: '8941973' })
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, hardcoverEditionId: '8941974' }) })

    const { form, load, save } = useMetadataEditor()
    load(book)
    expect(form.hardcoverId).toBe('old-book-slug')
    expect(form.hardcoverEditionId).toBe('8941973')

    form.hardcoverEditionId = '8941974'
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: { hardcoverEditionId: '8941974' },
      lockedFields: [],
    })
  })

  it('normalizes a zero page count to null in the save payload', async () => {
    const book = makeBook({ pageCount: 320 })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.pageCount = 0
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const { metadata } = JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }
    expect(metadata.pageCount).toBeNull()
  })

  it('sends a positive page count change unchanged', async () => {
    const book = makeBook({ pageCount: null })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.pageCount = 250
    await save(book.id, [])

    const [, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const { metadata } = JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }
    expect(metadata.pageCount).toBe(250)
  })

  it('omits an unchanged page count when a zero normalizes to the existing null', async () => {
    const book = makeBook({ pageCount: null })
    apiMock.mockResolvedValue({ ok: true, json: async () => book })

    const { form, load, save } = useMetadataEditor()
    load(book)
    form.pageCount = 0
    await save(book.id, [])

    const [url, req] = apiMock.mock.calls[0] as [string, RequestInit]
    const { metadata } = JSON.parse(String(req.body)) as { metadata: Record<string, unknown> }
    expect(metadata).not.toHaveProperty('pageCount')
    expect(url).toBe('/api/v1/books/1/metadata-and-locks')
  })

  it('can save lock-only changes through the atomic endpoint without metadata fields', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, lockedFields: ['title'] }) })

    const { load, save } = useMetadataEditor()
    load(book)
    await save(book.id, ['title'])

    const [url, req] = apiMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/api/v1/books/1/metadata-and-locks')
    expect(JSON.parse(String(req.body))).toEqual({
      metadata: {},
      lockedFields: ['title'],
    })
  })

  it('reset restores the loaded snapshot and clears the dirty flag', () => {
    const book = makeBook({ title: 'Original Title' })

    const { form, load, reset, isDirty } = useMetadataEditor()
    load(book)
    form.title = 'Changed Title'
    expect(isDirty.value).toBe(true)

    reset()
    expect(form.title).toBe('Original Title')
    expect(isDirty.value).toBe(false)
  })

  // Regression: a rejected save used to surface as a bare "HTTP 400", so the only text naming the
  // field the server refused was left in the response body. See issue #1015.
  it('keeps the server validation detail when a save is rejected', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        statusCode: 400,
        message: ['amazonId must be shorter than or equal to 20 characters'],
        error: 'Bad Request',
      }),
    })

    const { load, save, error } = useMetadataEditor()
    load(book)
    const result = await save(book.id, [])

    expect(result).toBeNull()
    expect(error.value).toEqual({ detail: 'amazonId must be shorter than or equal to 20 characters', status: 400 })
  })

  it('reports the status alone when the failure body carries no message', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({ statusCode: 500 }) })

    const { load, save, error } = useMetadataEditor()
    load(book)

    expect(await save(book.id, [])).toBeNull()
    expect(error.value).toEqual({ detail: null, status: 500 })
  })

  it('reports neither detail nor status when the request never reached the server', async () => {
    const book = makeBook()
    apiMock.mockRejectedValue(new Error('Failed to fetch'))

    const { load, save, error } = useMetadataEditor()
    load(book)

    expect(await save(book.id, [])).toBeNull()
    expect(error.value).toEqual({ detail: null, status: null })
  })

  it('does not advance the snapshot when a save is rejected, so a retry resends the change', async () => {
    const book = makeBook({ title: 'Original Title' })
    apiMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ message: 'nope' }) })

    const { form, load, save, isDirty } = useMetadataEditor()
    load(book)
    form.title = 'Changed Title'
    await save(book.id, [])

    expect(isDirty.value).toBe(true)

    apiMock.mockResolvedValue({ ok: true, json: async () => ({ ...book, title: 'Changed Title' }) })
    await save(book.id, [])

    const [, retry] = apiMock.mock.calls[1] as [string, RequestInit]
    expect(JSON.parse(String(retry.body)).metadata).toEqual({ title: 'Changed Title' })
    expect(isDirty.value).toBe(false)
  })

  it('clears a previous failure once a save succeeds', async () => {
    const book = makeBook()
    apiMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ message: 'nope' }) })

    const { load, save, error } = useMetadataEditor()
    load(book)
    await save(book.id, [])
    expect(error.value).not.toBeNull()

    apiMock.mockResolvedValue({ ok: true, json: async () => book })
    await save(book.id, [])

    expect(error.value).toBeNull()
  })

  describe('for an issue of a magazine', () => {
    const issue = {
      date: '1930-12-01',
      precision: 'month',
      endDate: null,
      number: '57',
      numberEnd: null,
      volume: null,
      label: null,
      special: false,
    } as const
    const magazine = {
      seriesId: 191,
      seriesName: 'Amazing Stories',
      seriesIndex: '57',
      unit: 'issue',
      volumeIndex: null,
      displayOrder: 0,
      expectedBookCount: null,
      kind: 'periodical',
    } as const

    it('sends one issue date and never a day or a year of its own', async () => {
      apiMock.mockResolvedValue({ ok: true, json: async () => ({ book: makeBook() }) })
      const editor = useMetadataEditor()
      editor.load(makeBook({ publishedDate: '1930-12-01', publishedYear: 1930, issue, seriesMemberships: [magazine] }))
      expect(editor.isIssue.value).toBe(true)
      expect(editor.isDirty.value).toBe(false)

      editor.form.issueDate = { date: '1930-11-01', precision: 'month', endDate: null }
      editor.form.publishedYear = 1999
      await editor.save(1, [])

      expect(JSON.parse(apiMock.mock.calls[0]![1]!.body as string).metadata).toEqual({
        issueDate: { date: '1930-11-01', precision: 'month', endDate: null },
      })
    })

    it('keeps it in its magazine, and takes it out when it is said to be a book of a series', async () => {
      apiMock.mockResolvedValue({ ok: true, json: async () => ({ book: makeBook() }) })
      const editor = useMetadataEditor()
      editor.load(makeBook({ issue, seriesMemberships: [magazine] }))

      editor.form.seriesMemberships = [{ ...editor.form.seriesMemberships[0]!, seriesIndex: '58' }]
      await editor.save(1, [])

      editor.form.seriesMemberships = [{ ...editor.form.seriesMemberships[0]!, kind: 'books', unit: 'volume' }]
      await editor.save(1, [])

      const sent = apiMock.mock.calls.map(([, init]) => JSON.parse(init!.body as string).metadata.seriesMemberships)
      expect(sent[0]).toEqual([expect.objectContaining({ seriesName: 'Amazing Stories', seriesIndex: '58', kind: 'periodical' })])
      expect(sent[1]).toEqual([expect.objectContaining({ seriesName: 'Amazing Stories', kind: 'books', unit: 'volume' })])
    })

    it('says nothing of the kind of a book series, so a magazine of that name can still be meant', async () => {
      apiMock.mockResolvedValue({ ok: true, json: async () => ({ book: makeBook() }) })
      const editor = useMetadataEditor()
      editor.load(makeBook({ seriesMemberships: [{ ...magazine, unit: null, kind: 'books' }] }))

      editor.form.seriesMemberships = [{ ...editor.form.seriesMemberships[0]!, seriesName: 'Wired' }]
      await editor.save(1, [])

      expect(JSON.parse(apiMock.mock.calls[0]![1]!.body as string).metadata.seriesMemberships[0]).not.toHaveProperty('kind')
    })
  })
})
