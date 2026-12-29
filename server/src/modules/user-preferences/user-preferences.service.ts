import {
  ACCENT_IDS,
  ANNOTATION_COLOR_NAME_MAX_ENTRIES,
  ANNOTATION_COLOR_NAME_MAX_LENGTH,
  ANNOTATION_COLOR_NAME_PREFERENCES_DEFAULTS,
  AUTHOR_COVER_SHAPES,
  BACKGROUND_IDS,
  BOOK_CARD_PRIMARY_ACTIONS,
  BOOK_COVER_DISPLAY_MODES,
  BOOK_DETAIL_COVER_TINTS,
  BOOK_REQUEST_FORMATS_BY_MEDIA_KIND,
  BOOK_REQUEST_SETUP_MEDIA,
  BOOK_SHADOW_STRENGTHS,
  BOOK_SPINE_OVERLAYS,
  BOOK_THUMBNAIL_CLICK_ACTION,
  BOOK_VIEW_MODES,
  CARD_INFO_MODES,
  CARD_OVERLAY_KEYS,
  COVER_SEARCH_DEFAULT_PROVIDERS,
  COVER_SIZE_SCOPES,
  DEFAULT_BOOK_REQUEST_PREFERENCES,
  DEFAULT_READ_ALOUD_PREFERENCES,
  RETIRED_BOOK_REQUEST_PREFERENCE_FIELDS,
  DEFAULT_COVER_SEARCH_PROVIDER,
  DEFAULT_TITLE_ORDER_PREFERENCES,
  FONT_FAMILY_NAME_MAX_LENGTH,
  FORMAT_BADGE_STYLES,
  GLOW_REACH_MAX,
  GLOW_REACH_MIN,
  GLOW_TEXTURE_IDS,
  GRID_CARD_LABEL_FIELDS,
  MAX_BOOK_REQUEST_LIBRARY_SETUPS,
  MAX_SERVER_FONTS,
  PLACEHOLDER_COVER_STYLES,
  RADIUS_IDS,
  REQUEST_LANGUAGE_CODES,
  SERIES_CARD_COVER_MODES,
  STYLE_IDS,
  SUPPORTED_LOCALES,
  SURFACE_OPACITY_MAX,
  SURFACE_OPACITY_MIN,
  SURFACE_PALETTE_IDS,
  TABLE_DENSITIES,
  THEME_IDS,
  TITLE_ORDER_MODES,
  type AnnotationColorNamePreferences,
  type BookRequestLibrarySetup,
  type BookRequestMediaKind,
  type BookRequestPreferences,
  type DisplayPreferences,
  type CoverSearchPreferences,
  type LocalePreferences,
  type ReadAloudPreferences,
  type ServerFontPreferences,
  type ThemePreferences,
  type TitleOrderMode,
  type TitleOrderPreferences,
  type WhatsNewPreferences,
} from '@bookorbit/types';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { sanitizeLogValue } from '../../common/utils/log-sanitize.utils';
import { UserPreferencesRepository } from './user-preferences.repository';

const THEME_PREFERENCES_SCHEMA = z
  .object({
    theme: z.enum(THEME_IDS),
    accent: z.enum(ACCENT_IDS),
    radius: z.enum(RADIUS_IDS),
    background: z.enum(BACKGROUND_IDS),
    brightness: z.number().int().min(0).max(100),
    surfaceOpacity: z.number().int().min(SURFACE_OPACITY_MIN).max(SURFACE_OPACITY_MAX).optional(),
    style: z.enum(STYLE_IDS).optional(),
    surfacePalette: z.enum(SURFACE_PALETTE_IDS).optional(),
    glowReach: z.number().int().min(GLOW_REACH_MIN).max(GLOW_REACH_MAX).optional(),
    glowTexture: z.enum(GLOW_TEXTURE_IDS).optional(),
  })
  .strict();

const DISPLAY_PREFERENCES_SCHEMA = z
  .object({
    portraitCoverSize: z.number().int().min(100).max(400),
    squareCoverSize: z.number().int().min(100).max(400),
    coverSizeScope: z.enum(COVER_SIZE_SCOPES),
    gridGap: z.number().int().min(1).max(80),
    portraitGridGap: z.number().int().min(1).max(80),
    squareGridGap: z.number().int().min(1).max(80),
    viewMode: z.enum(BOOK_VIEW_MODES),
    cardOverlays: z.array(z.enum(CARD_OVERLAY_KEYS)),
    formatBadgeStyle: z.enum(FORMAT_BADGE_STYLES).default('underline'),
    showJumpRails: z.boolean().default(true),
    smartScopeFilterExpanded: z.boolean(),
    authorCoverSize: z.number().int().min(100).max(400),
    authorCoverShape: z.enum(AUTHOR_COVER_SHAPES),
    authorRowDensity: z.enum(TABLE_DENSITIES).default('comfortable'),
    authorCoverFallback: z.boolean().default(false),
    tableZebraStriping: z.boolean(),
    tableDensity: z.enum(TABLE_DENSITIES),
    bookSpineOverlay: z.enum(BOOK_SPINE_OVERLAYS),
    showSpineOnComics: z.boolean().default(false),
    bookShadowStrength: z.enum(BOOK_SHADOW_STRENGTHS),
    bookCoverDisplayMode: z.enum(BOOK_COVER_DISPLAY_MODES),
    bookDetailCoverTint: z.enum(BOOK_DETAIL_COVER_TINTS).default('single'),
    seriesCardCoverMode: z.enum(SERIES_CARD_COVER_MODES).default('stack'),
    gridCardPrimaryLabel: z.enum(GRID_CARD_LABEL_FIELDS).default('hidden'),
    gridCardSecondaryLabel: z.enum(GRID_CARD_LABEL_FIELDS).default('hidden'),
    cardInfoMode: z.enum(CARD_INFO_MODES).default('hover-overlay'),
    bookCardPrimaryAction: z.enum(BOOK_CARD_PRIMARY_ACTIONS).default('read'),
    thumbnailClickAction: z.enum(BOOK_THUMBNAIL_CLICK_ACTION).default('details'),
    openHighlightsInPeek: z.boolean().default(false),
    placeholderCoverStyle: z.enum(PLACEHOLDER_COVER_STYLES).default('bauhaus'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (new Set(data.cardOverlays).size !== data.cardOverlays.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['cardOverlays'],
        message: 'cardOverlays must not contain duplicate values',
      });
    }
  }) satisfies z.ZodType<DisplayPreferences>;

const COVER_SEARCH_PREFERENCES_SCHEMA = z
  .object({
    defaultProvider: z.enum(COVER_SEARCH_DEFAULT_PROVIDERS),
  })
  .strict();

const COVER_SEARCH_DEFAULTS: CoverSearchPreferences = {
  defaultProvider: DEFAULT_COVER_SEARCH_PROVIDER,
};

/**
 * Destinations used to live here: first one pair for every medium, then one pair per medium. Both
 * are now answered by the instance default, so a client that still sends either shape has it
 * dropped on the way in rather than refused.
 */
function dropRetiredFields(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const record = { ...(value as Record<string, unknown>) };
  for (const field of RETIRED_BOOK_REQUEST_PREFERENCE_FIELDS) delete record[field];
  return record;
}

/**
 * Restricted to codes the release matcher can actually compare: a language it does not know is a
 * hard filter nothing satisfies, so storing one would reject every release rather than leaving the
 * field open.
 */
const REQUEST_LANGUAGE_SCHEMA = z
  .string()
  .refine((value) => REQUEST_LANGUAGE_CODES.includes(value), { message: 'must be a language the release matcher can compare' })
  .nullable();

const LIBRARY_ID_SCHEMA = z.number().int().positive();

function preferredFormatsSchema(mediaKind: BookRequestMediaKind) {
  const known = BOOK_REQUEST_FORMATS_BY_MEDIA_KIND[mediaKind];
  return z
    .array(z.string().refine((value) => known.includes(value), { message: `must be a format an ${mediaKind} can have` }))
    .max(known.length)
    .optional();
}

const LIBRARY_SETUP_SCHEMA = z
  .object({
    libraryId: LIBRARY_ID_SCHEMA,
    media: z.enum(BOOK_REQUEST_SETUP_MEDIA),
    preferredFormats: z
      .object({ ebook: preferredFormatsSchema('ebook'), audiobook: preferredFormatsSchema('audiobook') })
      .strict()
      .optional(),
    audiobookLibraryId: LIBRARY_ID_SCHEMA.nullable().optional(),
  })
  .strict();

const LIBRARY_SETUPS_SCHEMA = z
  .array(LIBRARY_SETUP_SCHEMA)
  .max(MAX_BOOK_REQUEST_LIBRARY_SETUPS)
  .refine((setups) => new Set(setups.map((setup) => setup.libraryId)).size === setups.length, { message: 'must hold one setup per library' });

/** What a save may carry. Only the fields it names are written, so one setting never clears another. */
const BOOK_REQUEST_PREFERENCES_UPDATE_SCHEMA = z.preprocess(
  dropRetiredFields,
  z.object({ defaultLanguage: REQUEST_LANGUAGE_SCHEMA.optional(), librarySetups: LIBRARY_SETUPS_SCHEMA.optional() }).strict(),
);

/**
 * What a stored row reads back as. Each part falls back on its own: a language or a setup this build
 * cannot read is left out, and takes nothing else down with it.
 */
const STORED_BOOK_REQUEST_PREFERENCES_SCHEMA = z.object({
  defaultLanguage: REQUEST_LANGUAGE_SCHEMA.catch(DEFAULT_BOOK_REQUEST_PREFERENCES.defaultLanguage),
  librarySetups: z
    .array(LIBRARY_SETUP_SCHEMA.nullable().catch(null))
    .catch([])
    .transform((setups) => {
      const byLibrary = new Map<number, BookRequestLibrarySetup>();
      for (const setup of setups) if (setup && !byLibrary.has(setup.libraryId)) byLibrary.set(setup.libraryId, setup);
      return [...byLibrary.values()];
    }),
});

/**
 * Any well-formed language subtag, not only the current speech model's: the model's language list
 * can grow, and the dialog ignores a stored language it cannot offer.
 */
const READ_ALOUD_PREFERENCES_SCHEMA = z
  .object({
    defaultLanguage: z
      .string()
      .regex(/^[a-z]{2,3}$/, 'must be a lowercase language subtag')
      .nullable()
      .default(null),
    defaultGranularity: z.enum(['sentence', 'word']).optional(),
  })
  .strict() satisfies z.ZodType<ReadAloudPreferences>;

const LOCALE_PREFERENCES_SCHEMA = z
  .object({
    locale: z.enum(SUPPORTED_LOCALES),
  })
  .strict();

const TITLE_ORDER_PREFERENCES_SCHEMA = z
  .object({
    mode: z.enum(TITLE_ORDER_MODES),
  })
  .strict() satisfies z.ZodType<TitleOrderPreferences>;

const WHATS_NEW_PREFERENCES_SCHEMA = z
  .object({
    lastSeenVersion: z.string().min(1).max(50).optional(),
    popupEnabled: z.boolean().optional(),
  })
  .strict();

const WHATS_NEW_DEFAULTS: WhatsNewPreferences = { lastSeenVersion: null, popupEnabled: true };
// Bounded by the server font cap: a reader cannot hide more families than can exist.
const SERVER_FONT_PREFERENCES_SCHEMA = z
  .object({
    hiddenFamilies: z.array(z.string().min(1).max(FONT_FAMILY_NAME_MAX_LENGTH)).max(MAX_SERVER_FONTS),
  })
  .strict();

const ANNOTATION_COLOR_KEY = /^#[0-9a-fA-F]{6}$/;

/**
 * Keys normalise to uppercase so `#facc15` and `#FACC15` name one colour, and a blank label drops
 * its entry, which is how a client clears a name. The cap applies to what is actually stored.
 */
const ANNOTATION_COLOR_NAME_PREFERENCES_SCHEMA = z
  .object({
    names: z
      .record(z.string().regex(ANNOTATION_COLOR_KEY, 'must be a #RRGGBB colour'), z.string().trim().max(ANNOTATION_COLOR_NAME_MAX_LENGTH))
      .transform((names, ctx) => {
        const normalized: Record<string, string> = {};
        for (const [key, label] of Object.entries(names)) {
          if (label === '') continue;
          const color = key.toUpperCase();
          if (Object.hasOwn(normalized, color)) {
            ctx.addIssue({ code: 'custom', path: [key], message: 'names the same colour as another key' });
            return z.NEVER;
          }
          normalized[color] = label;
        }
        if (Object.keys(normalized).length > ANNOTATION_COLOR_NAME_MAX_ENTRIES) {
          ctx.addIssue({ code: 'custom', message: `must name at most ${ANNOTATION_COLOR_NAME_MAX_ENTRIES} colours` });
          return z.NEVER;
        }
        return normalized;
      }),
  })
  .strict() satisfies z.ZodType<AnnotationColorNamePreferences>;

@Injectable()
export class UserPreferencesService {
  private readonly logger = new Logger(UserPreferencesService.name);

  constructor(private readonly repo: UserPreferencesRepository) {}

  async getWhatsNewPreferences(userId: number): Promise<WhatsNewPreferences> {
    const row = await this.repo.findByCategory(userId, 'whats-new');
    if (!row) return { ...WHATS_NEW_DEFAULTS };
    const stored = row.data as Partial<WhatsNewPreferences>;
    return {
      lastSeenVersion: stored.lastSeenVersion ?? null,
      popupEnabled: stored.popupEnabled ?? true,
    };
  }

  async upsertWhatsNewPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_whats_new] [start] userId=${userId} - upsert whats-new preferences started`);

    const result = WHATS_NEW_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid whats-new preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      const existing = await this.getWhatsNewPreferences(userId);
      const merged: WhatsNewPreferences = { ...existing, ...result.data };
      await this.repo.upsert(userId, 'whats-new', { ...merged });
      const durationMs = Date.now() - start;
      this.logger.log(`[user_preferences.upsert_whats_new] [end] userId=${userId} durationMs=${durationMs} - upsert whats-new preferences completed`);
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_whats_new] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert whats-new preferences failed`,
      );
      throw err;
    }
  }

  /** An absent or unreadable preference is Library Order, the same on a fresh installation as after an upgrade. */
  async getTitleOrderPreferences(userId: number): Promise<TitleOrderPreferences> {
    const row = await this.repo.findByCategory(userId, 'title-order');
    const result = TITLE_ORDER_PREFERENCES_SCHEMA.safeParse(row?.data);
    return result.success ? result.data : { ...DEFAULT_TITLE_ORDER_PREFERENCES };
  }

  async getTitleOrderMode(userId: number): Promise<TitleOrderMode> {
    return (await this.getTitleOrderPreferences(userId)).mode;
  }

  async upsertTitleOrderPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const result = TITLE_ORDER_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid title order preferences at "${issuePath}": ${issueMessage}`);
    }

    await this.repo.upsert(userId, 'title-order', result.data);
  }

  async getServerFontPreferences(userId: number): Promise<ServerFontPreferences> {
    const row = await this.repo.findByCategory(userId, 'server-fonts');
    const stored = (row?.data ?? {}) as Partial<ServerFontPreferences>;
    return { hiddenFamilies: Array.isArray(stored.hiddenFamilies) ? stored.hiddenFamilies : [] };
  }

  async upsertServerFontPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_server_fonts] [start] userId=${userId} - upsert server font preferences started`);

    const result = SERVER_FONT_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid server font preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      const hiddenFamilies = [...new Set(result.data.hiddenFamilies)];
      await this.repo.upsert(userId, 'server-fonts', { hiddenFamilies });
      const durationMs = Date.now() - start;
      this.logger.log(
        `[user_preferences.upsert_server_fonts] [end] userId=${userId} durationMs=${durationMs} hiddenCount=${hiddenFamilies.length} - upsert server font preferences completed`,
      );
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_server_fonts] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert server font preferences failed`,
      );
      throw err;
    }
  }

  async getAnnotationColorNamePreferences(userId: number): Promise<AnnotationColorNamePreferences> {
    const row = await this.repo.findByCategory(userId, 'annotation-colors');
    if (!row) return { names: { ...ANNOTATION_COLOR_NAME_PREFERENCES_DEFAULTS.names } };
    const stored = ANNOTATION_COLOR_NAME_PREFERENCES_SCHEMA.safeParse(row.data);
    return stored.success ? stored.data : { names: { ...ANNOTATION_COLOR_NAME_PREFERENCES_DEFAULTS.names } };
  }

  async upsertAnnotationColorNamePreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_annotation_colors] [start] userId=${userId} - upsert annotation colour names started`);

    const result = ANNOTATION_COLOR_NAME_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid annotation colour preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      await this.repo.upsert(userId, 'annotation-colors', { names: result.data.names });
      const durationMs = Date.now() - start;
      this.logger.log(
        `[user_preferences.upsert_annotation_colors] [end] userId=${userId} durationMs=${durationMs} namedCount=${Object.keys(result.data.names).length} - upsert annotation colour names completed`,
      );
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_annotation_colors] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert annotation colour names failed`,
      );
      throw err;
    }
  }

  async getLocalePreferences(userId: number): Promise<LocalePreferences | null> {
    const row = await this.repo.findByCategory(userId, 'locale');
    return row ? (row.data as LocalePreferences) : null;
  }

  async upsertLocalePreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_locale] [start] userId=${userId} - upsert locale preferences started`);

    const result = LOCALE_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid locale preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      await this.repo.upsert(userId, 'locale', result.data);
      const durationMs = Date.now() - start;
      this.logger.log(`[user_preferences.upsert_locale] [end] userId=${userId} durationMs=${durationMs} - upsert locale preferences completed`);
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_locale] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert locale preferences failed`,
      );
      throw err;
    }
  }

  async getThemePreferences(userId: number): Promise<ThemePreferences | null> {
    const row = await this.repo.findByCategory(userId, 'theme');
    return row ? (row.data as ThemePreferences) : null;
  }

  async getDisplayPreferences(userId: number): Promise<DisplayPreferences | null> {
    const row = await this.repo.findByCategory(userId, 'display');
    return row ? (row.data as DisplayPreferences) : null;
  }

  async getCoverSearchPreferences(userId: number): Promise<CoverSearchPreferences> {
    const row = await this.repo.findByCategory(userId, 'cover-search');
    const result = COVER_SEARCH_PREFERENCES_SCHEMA.safeParse(row?.data);
    return result.success ? result.data : { ...COVER_SEARCH_DEFAULTS };
  }

  async upsertCoverSearchPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const result = COVER_SEARCH_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid cover search preferences at "${issuePath}": ${issueMessage}`);
    }

    await this.repo.upsert(userId, 'cover-search', result.data);
  }

  async getBookRequestPreferences(userId: number): Promise<BookRequestPreferences> {
    const row = await this.repo.findByCategory(userId, 'book-requests');
    return STORED_BOOK_REQUEST_PREFERENCES_SCHEMA.parse(row?.data ?? {});
  }

  async upsertBookRequestPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const result = BOOK_REQUEST_PREFERENCES_UPDATE_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid book request preferences at "${issuePath}": ${issueMessage}`);
    }

    await this.repo.merge(userId, 'book-requests', result.data);
  }

  async getReadAloudPreferences(userId: number): Promise<ReadAloudPreferences> {
    const row = await this.repo.findByCategory(userId, 'read-aloud');
    const result = READ_ALOUD_PREFERENCES_SCHEMA.safeParse(row?.data);
    return result.success ? result.data : { ...DEFAULT_READ_ALOUD_PREFERENCES };
  }

  async upsertReadAloudPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const result = READ_ALOUD_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid read-aloud preferences at "${issuePath}": ${issueMessage}`);
    }

    const { defaultLanguage, defaultGranularity } = result.data;
    await this.repo.merge(userId, 'read-aloud', {
      ...(defaultGranularity === undefined || 'defaultLanguage' in data ? { defaultLanguage } : {}),
      ...(defaultGranularity === undefined ? {} : { defaultGranularity }),
    });
  }

  async upsertThemePreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_theme] [start] userId=${userId} - upsert theme preferences started`);

    const result = THEME_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid theme preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      await this.repo.upsert(userId, 'theme', result.data);
      const durationMs = Date.now() - start;
      this.logger.log(`[user_preferences.upsert_theme] [end] userId=${userId} durationMs=${durationMs} - upsert theme preferences completed`);
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_theme] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert theme preferences failed`,
      );
      throw err;
    }
  }

  async upsertDisplayPreferences(userId: number, data: Record<string, unknown>): Promise<void> {
    const start = Date.now();
    this.logger.log(`[user_preferences.upsert_display] [start] userId=${userId} - upsert display preferences started`);

    const result = DISPLAY_PREFERENCES_SCHEMA.safeParse(data);
    if (!result.success) {
      const firstIssue = result.error.issues[0];
      const issuePath = firstIssue?.path.length ? firstIssue.path.join('.') : 'settings';
      const issueMessage = firstIssue?.message ?? 'Invalid settings payload';
      throw new BadRequestException(`Invalid display preferences at "${issuePath}": ${issueMessage}`);
    }

    try {
      await this.repo.upsert(userId, 'display', result.data);
      const durationMs = Date.now() - start;
      this.logger.log(`[user_preferences.upsert_display] [end] userId=${userId} durationMs=${durationMs} - upsert display preferences completed`);
    } catch (err) {
      const durationMs = Date.now() - start;
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = sanitizeLogValue(err instanceof Error ? err.message : String(err));
      this.logger.error(
        `[user_preferences.upsert_display] [fail] userId=${userId} durationMs=${durationMs} errorClass=${errorClass} error="${error}" - upsert display preferences failed`,
      );
      throw err;
    }
  }
}
