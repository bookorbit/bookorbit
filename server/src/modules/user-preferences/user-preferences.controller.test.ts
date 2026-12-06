import type { Mocked } from 'vitest';
import {
  EMPTY_CONTENT_FILTER_RULES,
  type BookRequestPreferences,
  type CoverSearchPreferences,
  type DisplayPreferences,
  type LocalePreferences,
  type ThemePreferences,
} from '@bookorbit/types';

import type { RequestUser } from '../../common/types/request-user';
import { UserPreferencesController } from './user-preferences.controller';
import { UserPreferencesService } from './user-preferences.service';

function makeUser(overrides?: Partial<RequestUser>): RequestUser {
  return {
    id: 7,
    username: 'reader',
    name: 'Reader',
    email: null,
    active: true,
    isSuperuser: false,
    isDefaultPassword: false,
    tokenVersion: 1,
    settings: {},
    avatarUrl: null,
    provisioningMethod: 'local',
    permissions: [],
    ...overrides,
    contentFilters: EMPTY_CONTENT_FILTER_RULES,
  };
}

const validThemePreferences: ThemePreferences = {
  theme: 'dark',
  accent: 'blue',
  radius: 'rounded',
  background: 'vinyl',
  brightness: 35,
};

const validDisplayPreferences: DisplayPreferences = {
  portraitCoverSize: 180,
  squareCoverSize: 160,
  coverSizeScope: 'per-view',
  gridGap: 28,
  portraitGridGap: 24,
  squareGridGap: 20,
  viewMode: 'grid',
  cardOverlays: ['progress-bar', 'format', 'rating'],
  formatBadgeStyle: 'primary',
  showJumpRails: true,
  smartScopeFilterExpanded: true,
  authorCoverSize: 140,
  authorCoverShape: 'circle',
  authorRowDensity: 'comfortable',
  authorCoverFallback: false,
  tableZebraStriping: false,
  tableDensity: 'comfortable',
  bookSpineOverlay: 'subtle',
  showSpineOnComics: false,
  bookShadowStrength: 'strong',
  bookCoverDisplayMode: 'natural-bottom',
  bookDetailCoverTint: 'duotone',
  seriesCardCoverMode: 'stack',
  gridCardPrimaryLabel: 'hidden',
  gridCardSecondaryLabel: 'hidden',
  cardInfoMode: 'hover-overlay',
  thumbnailClickAction: 'reader',
  openHighlightsInPeek: false,
  placeholderCoverStyle: 'bauhaus',
};

const validLocalePreferences: LocalePreferences = {
  locale: 'nl',
};

const validCoverSearchPreferences: CoverSearchPreferences = {
  defaultProvider: 'itunes',
};

describe('UserPreferencesController', () => {
  let service: Mocked<UserPreferencesService>;
  let controller: UserPreferencesController;

  beforeEach(() => {
    service = {
      getThemePreferences: vi.fn(),
      getDisplayPreferences: vi.fn(),
      getLocalePreferences: vi.fn(),
      getCoverSearchPreferences: vi.fn(),
      getBookRequestPreferences: vi.fn(),
      upsertThemePreferences: vi.fn(),
      upsertDisplayPreferences: vi.fn(),
      upsertLocalePreferences: vi.fn(),
      upsertCoverSearchPreferences: vi.fn(),
      upsertBookRequestPreferences: vi.fn(),
      getReadAloudPreferences: vi.fn(),
      upsertReadAloudPreferences: vi.fn(),
      getComicChapterViewPreferences: vi.fn(),
      upsertComicChapterViewPreferences: vi.fn(),
      getAnnotationColorNamePreferences: vi.fn(),
      upsertAnnotationColorNamePreferences: vi.fn(),
    } as unknown as Mocked<UserPreferencesService>;

    controller = new UserPreferencesController(service);
  });

  it('GET /theme returns null settings when no saved preferences exist', async () => {
    service.getThemePreferences.mockResolvedValueOnce(null);

    await expect(controller.getThemePreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: null });
    expect(service.getThemePreferences).toHaveBeenCalledWith(11);
  });

  it('GET /theme returns saved settings when present', async () => {
    service.getThemePreferences.mockResolvedValueOnce(validThemePreferences);

    await expect(controller.getThemePreferences(makeUser())).resolves.toEqual({ settings: validThemePreferences });
  });

  it('PUT /theme delegates valid payloads to the service and returns 204', async () => {
    const user = makeUser({ id: 42 });
    const dto = { settings: validThemePreferences };

    await expect(controller.upsertThemePreferences(dto, user)).resolves.toBeUndefined();
    expect(service.upsertThemePreferences).toHaveBeenCalledWith(42, validThemePreferences);
  });

  it('PUT /theme forwards the current user id to the service', async () => {
    const user = makeUser({ id: 99 });

    await controller.upsertThemePreferences({ settings: validThemePreferences }, user);

    expect(service.upsertThemePreferences).toHaveBeenCalledWith(99, validThemePreferences);
  });

  it('GET /display returns null settings when no saved preferences exist', async () => {
    service.getDisplayPreferences.mockResolvedValueOnce(null);

    await expect(controller.getDisplayPreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: null });
    expect(service.getDisplayPreferences).toHaveBeenCalledWith(11);
  });

  it('GET /display returns saved settings when present', async () => {
    service.getDisplayPreferences.mockResolvedValueOnce(validDisplayPreferences);

    await expect(controller.getDisplayPreferences(makeUser())).resolves.toEqual({ settings: validDisplayPreferences });
  });

  it('PUT /display delegates valid payloads to the service and returns 204', async () => {
    const user = makeUser({ id: 42 });
    const dto = { settings: validDisplayPreferences as unknown as Record<string, unknown> };

    await expect(controller.upsertDisplayPreferences(dto, user)).resolves.toBeUndefined();
    expect(service.upsertDisplayPreferences).toHaveBeenCalledWith(42, validDisplayPreferences);
  });

  it('PUT /display forwards the current user id to the service', async () => {
    const user = makeUser({ id: 99 });

    await controller.upsertDisplayPreferences({ settings: validDisplayPreferences as unknown as Record<string, unknown> }, user);

    expect(service.upsertDisplayPreferences).toHaveBeenCalledWith(99, validDisplayPreferences);
  });

  it('GET /cover-search returns the current user preference', async () => {
    service.getCoverSearchPreferences.mockResolvedValueOnce(validCoverSearchPreferences);

    await expect(controller.getCoverSearchPreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: validCoverSearchPreferences });
    expect(service.getCoverSearchPreferences).toHaveBeenCalledWith(11);
  });

  it('PUT /cover-search forwards the current user id and settings', async () => {
    const dto = { settings: validCoverSearchPreferences as unknown as Record<string, unknown> };

    await expect(controller.upsertCoverSearchPreferences(dto, makeUser({ id: 42 }))).resolves.toBeUndefined();
    expect(service.upsertCoverSearchPreferences).toHaveBeenCalledWith(42, validCoverSearchPreferences);
  });

  it('GET /book-requests returns the pinned request destination', async () => {
    const preferences: BookRequestPreferences = { defaultLibraryId: 4, defaultFolderId: 9 };
    service.getBookRequestPreferences.mockResolvedValueOnce(preferences);

    await expect(controller.getBookRequestPreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: preferences });
    expect(service.getBookRequestPreferences).toHaveBeenCalledWith(11);
  });

  it('PUT /book-requests forwards the current user id and settings', async () => {
    const dto = { settings: { defaultLibraryId: 4, defaultFolderId: null } };

    await expect(controller.upsertBookRequestPreferences(dto, makeUser({ id: 42 }))).resolves.toBeUndefined();
    expect(service.upsertBookRequestPreferences).toHaveBeenCalledWith(42, dto.settings);
  });

  it("GET /read-aloud returns the current user's saved default language", async () => {
    service.getReadAloudPreferences.mockResolvedValueOnce({ defaultLanguage: 'en' });

    await expect(controller.getReadAloudPreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: { defaultLanguage: 'en' } });
    expect(service.getReadAloudPreferences).toHaveBeenCalledWith(11);
  });

  it('PUT /read-aloud forwards the current user id and settings', async () => {
    const dto = { settings: { defaultLanguage: 'de' } };

    await expect(controller.upsertReadAloudPreferences(dto, makeUser({ id: 42 }))).resolves.toBeUndefined();
    expect(service.upsertReadAloudPreferences).toHaveBeenCalledWith(42, dto.settings);
  });

  it('GET and PUT /comic-chapter-views pass the current user through', async () => {
    service.getComicChapterViewPreferences.mockResolvedValueOnce({ views: { 'series:3': 'list' } });
    await expect(controller.getComicChapterViewPreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: { views: { 'series:3': 'list' } } });
    expect(service.getComicChapterViewPreferences).toHaveBeenCalledWith(11);

    const dto = { settings: { views: { 'series:3': 'grid' } } };
    await expect(controller.upsertComicChapterViewPreferences(dto, makeUser({ id: 42 }))).resolves.toBeUndefined();
    expect(service.upsertComicChapterViewPreferences).toHaveBeenCalledWith(42, dto.settings);
  });

  it('GET /locale returns null settings when no saved preferences exist', async () => {
    service.getLocalePreferences.mockResolvedValueOnce(null);

    await expect(controller.getLocalePreferences(makeUser({ id: 11 }))).resolves.toEqual({ settings: null });
    expect(service.getLocalePreferences).toHaveBeenCalledWith(11);
  });

  it('GET /locale returns saved settings when present', async () => {
    service.getLocalePreferences.mockResolvedValueOnce(validLocalePreferences);

    await expect(controller.getLocalePreferences(makeUser())).resolves.toEqual({ settings: validLocalePreferences });
  });

  it('PUT /locale delegates valid payloads to the service and returns 204', async () => {
    const user = makeUser({ id: 42 });
    const dto = { settings: validLocalePreferences as unknown as Record<string, unknown> };

    await expect(controller.upsertLocalePreferences(dto, user)).resolves.toBeUndefined();
    expect(service.upsertLocalePreferences).toHaveBeenCalledWith(42, validLocalePreferences);
  });

  it('PUT /locale forwards the current user id to the service', async () => {
    const user = makeUser({ id: 99 });

    await controller.upsertLocalePreferences({ settings: validLocalePreferences as unknown as Record<string, unknown> }, user);

    expect(service.upsertLocalePreferences).toHaveBeenCalledWith(99, validLocalePreferences);
  });

  it('GET /annotation-colors wraps the named colours in settings', async () => {
    service.getAnnotationColorNamePreferences.mockResolvedValueOnce({ names: { '#FACC15': 'Ideas' } });

    await expect(controller.getAnnotationColorNamePreferences(makeUser({ id: 11 }))).resolves.toEqual({
      settings: { names: { '#FACC15': 'Ideas' } },
    });
    expect(service.getAnnotationColorNamePreferences).toHaveBeenCalledWith(11);
  });

  it('PUT /annotation-colors forwards the current user id and settings', async () => {
    const settings = { names: { '#facc15': 'Ideas' } };

    await expect(controller.upsertAnnotationColorNamePreferences({ settings }, makeUser({ id: 42 }))).resolves.toBeUndefined();
    expect(service.upsertAnnotationColorNamePreferences).toHaveBeenCalledWith(42, settings);
  });
});
