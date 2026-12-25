import { execFile as execFileCallback, spawn } from 'child_process';
import { open } from 'node:fs/promises';
import { extname } from 'path';
import { promisify } from 'util';
import { parseSeriesIndex as parseSeriesIndexLabel, type AudiobookChapter } from '@bookorbit/types';
import type { IAudioMetadata, IFormat, IOptions } from 'music-metadata';
import { parsePublishedDateKey, parsePublishedYear, publishedYearFromDateKey } from '../../../common/utils/published-date.utils';
import { prepareEmbeddedCover } from '../lib/cover';

const execFile = promisify(execFileCallback);

const FFPROBE_PATH = process.env.FFPROBE_PATH?.trim() || 'ffprobe';
const FFMPEG_PATH = process.env.FFMPEG_PATH?.trim() || 'ffmpeg';
// A chapter-rich audiobook prints far more than execFile's 1 MB default, and an overflow there
// would surface as a failed read of a perfectly good file.
const FFPROBE_OUTPUT_MAX_BUFFER_BYTES = 10 * 1024 * 1024;
const MAX_EMBEDDED_COVER_BYTES = 32 * 1_024 * 1_024;

export interface AudioExtractResult {
  title: string | null;
  subtitle: string | null;
  authors: { name: string; sortName: string | null }[];
  narrators: string[];
  publisher: string | null;
  publishedDate: string | null;
  publishedYear: number | null;
  description: string | null;
  language: string | null;
  seriesName: string | null;
  seriesIndex: string | null;
  genres: string[];
  audibleId: string | null;
  librofmId: string | null;
  durationSeconds: number | null;
  chapters: AudiobookChapter[];
  coverBytes: Buffer | null;
}

type AudioTagFields = Omit<AudioExtractResult, 'language' | 'durationSeconds' | 'chapters' | 'coverBytes'>;

export interface AudioChapterProbe {
  chapters: AudiobookChapter[];
  durationMs: number | null;
}

export interface AudioFileProbe extends AudioChapterProbe {
  /** Whole seconds, the precision every stored per-file length uses. */
  durationSeconds: number | null;
}

interface FfprobeStream {
  codec_type: string;
  codec_name: string;
  tags?: Record<string, string>;
}

interface FfprobeChapter {
  start_time: string;
  tags?: Record<string, string>;
}

interface FfprobeOutput {
  format?: {
    format_name?: string;
    duration?: string;
    tags?: Record<string, string>;
  };
  streams?: FfprobeStream[];
  chapters?: FfprobeChapter[];
}

/**
 * Tags, length, chapters and cover of one file. The in-process parser reads them, and ffprobe with
 * ffmpeg takes over for any file it cannot read, or finds no plausible length or chapters in.
 * Null means neither could read the file, which is not the same as a file that carries no tags:
 * callers persist what they get, so a failed read must never be mistaken for empty metadata.
 */
export async function extractAudioMetadata(absolutePath: string, options: { cover?: boolean } = {}): Promise<AudioExtractResult | null> {
  return (await extractAudioMetadataInProcess(absolutePath, options)) ?? extractAudioMetadataWithFfprobe(absolutePath, options);
}

async function extractAudioMetadataWithFfprobe(absolutePath: string, options: { cover?: boolean }): Promise<AudioExtractResult | null> {
  try {
    const { stdout } = await execFile(
      FFPROBE_PATH,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_chapters', '-show_streams', absolutePath],
      { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: FFPROBE_OUTPUT_MAX_BUFFER_BYTES },
    );

    const data: FfprobeOutput = JSON.parse(stdout);
    const streams = data.streams ?? [];
    const tags = normalizeTags(data.format?.tags ?? {});
    addAudioStreamTags(tags, streams);

    return {
      ...audioTagFields(tags),
      language: resolveLanguage(tags, streams),
      durationSeconds: parseDurationSeconds(data.format?.duration),
      chapters: mapChapters(data.chapters ?? []),
      coverBytes: options.cover === false ? null : await extractCoverBytes(absolutePath, streams),
    };
  } catch {
    return null;
  }
}

async function extractAudioMetadataInProcess(absolutePath: string, options: { cover?: boolean }): Promise<AudioExtractResult | null> {
  try {
    const metadata = await parseAudioFileInProcess(absolutePath, {
      ...IN_PROCESS_TAG_OPTIONS,
      duration: AUDIO_FORMATS_READ_TO_END.has(extname(absolutePath).toLowerCase()),
      skipCovers: options.cover === false,
    });
    if (!metadata || metadata.format.hasAudio === false) return null;
    // A VBR MP3 without a length header has no length unless read to its end; ffprobe estimates it,
    // and the tags stay the parser's, which decodes ID3v1 text that ffprobe garbles.
    const seconds = hasNoLength(metadata.format) ? await ffprobeLengthSeconds(absolutePath) : plausibleLengthSeconds(metadata.format);
    if (seconds === undefined) return null;
    const chapters = await readParsedChapters(absolutePath, metadata.format, seconds);
    if (!chapters) return null;

    const tags = parsedTags(metadata);
    return {
      ...audioTagFields(tags),
      language: normalizeLanguageValue(tagValue(tags, 'language')) ?? (await audioTrackLanguage(metadata.format)),
      durationSeconds: Math.round(seconds),
      chapters,
      coverBytes: options.cover === false ? null : await inProcessCoverBytes(absolutePath, metadata),
    };
  } catch {
    return null;
  }
}

function audioTagFields(tags: Record<string, string>): AudioTagFields {
  const rawAlbumArtist = tagValue(tags, 'albumartist') ?? tagValue(tags, 'album_artist');
  const rawArtist = tagValue(tags, 'artist');
  const rawComposer = tagValue(tags, 'composer');

  const authorNames = rawAlbumArtist ? splitArtists(rawAlbumArtist) : rawArtist ? splitArtists(rawArtist) : [];
  const narratorNames = rawComposer
    ? splitNarrators(rawComposer)
    : rawAlbumArtist && rawArtist && normalizePersonTag(rawAlbumArtist) !== normalizePersonTag(rawArtist)
      ? splitNarrators(rawArtist)
      : [];

  const rawPublicationDate = tagValue(tags, 'date') ?? tagValue(tags, 'year');
  const publishedDate = parsePublishedDateKey(rawPublicationDate) ?? null;

  return {
    // Album tag is the audiobook title; fall back to track title.
    title: tagValue(tags, 'album') ?? tagValue(tags, 'title'),
    subtitle: tagValue(tags, 'subtitle'),
    authors: authorNames.map((name) => ({ name, sortName: null })),
    narrators: narratorNames,
    publisher: tagValue(tags, 'publisher'),
    publishedDate,
    publishedYear: publishedDate ? publishedYearFromDateKey(publishedDate) : (parsePublishedYear(rawPublicationDate) ?? null),
    description: resolveDescription(tagValue(tags, 'comment'), tagValue(tags, 'description'), tagValue(tags, 'lyrics'), tagValue(tags, 'synopsis')),
    seriesName: tagValue(tags, 'series') ?? tagValue(tags, 'show'),
    seriesIndex: parseSeriesIndex(
      tagValue(tags, 'series-part') ??
        tagValue(tags, 'part') ??
        tagValue(tags, 'series_part') ??
        tagValue(tags, 'seriespart') ??
        tagValue(tags, 'episode_id') ??
        tagValue(tags, 'episode_sort'),
    ),
    genres: splitTagList(tagValue(tags, 'genre'), ';'),
    audibleId: tagValue(tags, 'asin') ?? tagValue(tags, 'audible_asin'),
    librofmId: tagValue(tags, 'librofm_isbn'),
  };
}

type MusicMetadata = typeof import('music-metadata');
let musicMetadata: Promise<MusicMetadata> | null = null;
// music-metadata ships only as ESM; a dynamic import loads it from this CommonJS build.
const loadMusicMetadata = (): Promise<MusicMetadata> => (musicMetadata ??= import('music-metadata'));

/** What reads a file's length and chapters: the in-process parser, or ffprobe for every file. */
export type AudioProbeReader = 'builtin' | 'ffprobe';

// Ogg keeps its length only in the last page, so these need the parser's end-of-file read, which
// seeks there rather than scanning. Every other format states its length in the headers.
const AUDIO_FORMATS_READ_TO_END = new Set(['.ogg', '.oga', '.opus']);
// The same allowance ffprobe gets before it is killed; the read is aborted then and ffprobe takes over.
const IN_PROCESS_READ_TIMEOUT_MS = 30_000;
// The parser drops chapters past its cap with only a warning, where ffprobe returns every one.
const IN_PROCESS_MAX_CHAPTERS = 1000;
// No audiobook file runs a week; a longer answer is a misread.
const MAX_PLAUSIBLE_LENGTH_SECONDS = 7 * 24 * 60 * 60;
const IN_PROCESS_TAG_OPTIONS: IOptions = {
  // An MP3 with a constant bitrate but no length header is estimated from its size; one without a
  // header and a varying bitrate gets no length, and goes to ffprobe instead of being read to its end.
  estimateCbrDuration: true,
  // Skip legacy footers when a leading tag exists. Otherwise ID3v1 is still read, including Latin-1 text.
  skipPostHeaders: true,
  includeChapters: true,
  maxChapterCount: IN_PROCESS_MAX_CHAPTERS,
};

async function ffprobeLengthSeconds(absolutePath: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFile(FFPROBE_PATH, ['-v', 'quiet', '-print_format', 'json', '-show_entries', 'format=duration', absolutePath], {
      timeout: 30_000,
      killSignal: 'SIGKILL',
      maxBuffer: FFPROBE_OUTPUT_MAX_BUFFER_BYTES,
    });
    const seconds = Number.parseFloat((JSON.parse(stdout) as FfprobeOutput).format?.duration ?? '');
    return seconds > 0 && seconds <= MAX_PLAUSIBLE_LENGTH_SECONDS ? seconds : undefined;
  } catch {
    return undefined;
  }
}

async function parseAudioFileInProcess(absolutePath: string, options: IOptions): Promise<IAudioMetadata | null> {
  let timer: NodeJS.Timeout | undefined;
  const reading = new AbortController();
  try {
    const { parseFile } = await loadMusicMetadata();
    const timedOut = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        reading.abort();
        resolve(null);
      }, IN_PROCESS_READ_TIMEOUT_MS);
    });
    return await Promise.race([parseFile(absolutePath, { ...options, signal: reading.signal }), timedOut]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Length and chapters for one file, without tags or cover art. A scan needs both from every file of
 * a multi-file audiobook, so this is its one probe per file. The built-in reader parses the file
 * in-process and hands over to ffprobe for any file it cannot read, or reads implausibly. Null
 * when neither could read it.
 */
export async function probeAudioFile(absolutePath: string, reader: AudioProbeReader = 'ffprobe'): Promise<AudioFileProbe | null> {
  if (reader === 'builtin') {
    const probe = await probeAudioFileInProcess(absolutePath);
    if (probe) return probe;
  }
  return probeAudioFileWithFfprobe(absolutePath);
}

async function probeAudioFileInProcess(absolutePath: string): Promise<AudioFileProbe | null> {
  try {
    const parsed = await parseAudioFileInProcess(absolutePath, {
      duration: AUDIO_FORMATS_READ_TO_END.has(extname(absolutePath).toLowerCase()),
      includeChapters: true,
      maxChapterCount: IN_PROCESS_MAX_CHAPTERS,
      skipCovers: true,
    });
    if (!parsed) return null;
    const seconds = plausibleLengthSeconds(parsed.format);
    if (seconds === undefined) return null;
    const chapters = await readParsedChapters(absolutePath, parsed.format, seconds);
    if (!chapters) return null;
    return { chapters, durationMs: Math.round(seconds * 1000), durationSeconds: Math.round(seconds) };
  } catch {
    return null;
  }
}

function hasNoLength(format: IFormat): boolean {
  return format.duration === undefined && format.containerDuration === undefined;
}

function plausibleLengthSeconds(format: IFormat): number | undefined {
  // The container's length is what ffprobe reports; an MP4 audio track can run a few
  // milliseconds past it with encoder priming.
  const seconds = [format.containerDuration, format.duration].find((value) => value !== undefined && Number.isFinite(value) && value > 0);
  return seconds !== undefined && seconds <= MAX_PLAUSIBLE_LENGTH_SECONDS ? seconds : undefined;
}

// music-metadata reads Vorbis chapter comments but skips FLAC's binary CUESHEET block.
// Seek over payloads and defer unfamiliar layouts to ffprobe rather than declaring them chapterless.
async function needsFlacChapterProbe(absolutePath: string): Promise<boolean> {
  const file = await open(absolutePath, 'r');
  try {
    const header = Buffer.alloc(4);
    if ((await file.read(header, 0, 4, 0)).bytesRead !== 4 || header.toString('latin1') !== 'fLaC') return true;
    let offset = 4;
    for (let block = 0; block < 64; block++) {
      if ((await file.read(header, 0, 4, offset)).bytesRead !== 4) return true;
      const type = header[0]! & 0x7f;
      if (type === 5) return true; // CUESHEET
      if (header[0]! & 0x80) return false;
      offset += 4 + header.readUIntBE(1, 3);
    }
    return true;
  } finally {
    await file.close();
  }
}

async function readParsedChapters(absolutePath: string, format: IFormat, seconds: number): Promise<AudiobookChapter[] | null> {
  const chapters = format.chapters ?? [];
  if (format.container === 'FLAC' && !chapters.length && (await needsFlacChapterProbe(absolutePath))) {
    return (await probeAudioFileWithFfprobe(absolutePath))?.chapters ?? null;
  }
  if (chapters.length >= IN_PROCESS_MAX_CHAPTERS) return null;
  const mapped: AudiobookChapter[] = [];
  for (const chapter of chapters) {
    // ID3v2 chapters give seconds and no time scale; MP4 chapters count in their track's units.
    const startMs = Math.round((chapter.start / (chapter.timeScale ?? 1)) * 1000);
    if (!Number.isFinite(startMs) || startMs < (mapped.at(-1)?.startMs ?? 0) || startMs > seconds * 1000 + 1000) return null;
    // ffprobe names an untitled ID3v2 chapter after its element ID, and chapter writes are
    // verified against that reading, so the name has to match it.
    const title = chapter.timeScale === undefined ? chapter.title || chapter.id || '' : (chapter.title ?? '');
    mapped.push({ title, startMs });
  }
  return mapped;
}

async function probeAudioFileWithFfprobe(absolutePath: string): Promise<AudioFileProbe | null> {
  try {
    const { stdout } = await execFile(FFPROBE_PATH, ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_chapters', absolutePath], {
      timeout: 30_000,
      killSignal: 'SIGKILL',
      maxBuffer: FFPROBE_OUTPUT_MAX_BUFFER_BYTES,
    });
    const data: FfprobeOutput = JSON.parse(stdout);
    return {
      chapters: mapChapters(data.chapters ?? []),
      durationMs: parseDurationMs(data.format?.duration),
      durationSeconds: parseDurationSeconds(data.format?.duration),
    };
  } catch {
    return null;
  }
}

export async function probeAudioChapters(absolutePath: string, reader: AudioProbeReader = 'ffprobe'): Promise<AudioChapterProbe> {
  const probe = await probeAudioFile(absolutePath, reader);
  return probe ? { chapters: probe.chapters, durationMs: probe.durationMs } : { chapters: [], durationMs: null };
}

function mapChapters(chapters: FfprobeChapter[]): AudiobookChapter[] {
  return chapters.flatMap((ch) => {
    const startMs = parseChapterStartMs(ch.start_time);
    if (startMs === null) return [];
    return [{ title: ch.tags?.title ?? '', startMs }];
  });
}

/** Reads only the embedded picture, for callers that need a cover without the rest of the tags. */
export async function extractAudioCover(absolutePath: string): Promise<Buffer | null> {
  const metadata = await parseAudioFileInProcess(absolutePath, { duration: false, skipPostHeaders: true });
  if (metadata && metadata.format.hasAudio !== false) return inProcessCoverBytes(absolutePath, metadata);
  try {
    const { stdout } = await execFile(FFPROBE_PATH, ['-v', 'quiet', '-print_format', 'json', '-show_streams', absolutePath], {
      timeout: 30_000,
      killSignal: 'SIGKILL',
      maxBuffer: FFPROBE_OUTPUT_MAX_BUFFER_BYTES,
    });
    const data: FfprobeOutput = JSON.parse(stdout);
    return await extractCoverBytes(absolutePath, data.streams ?? []);
  } catch {
    return null;
  }
}

/** The stored picture; ffmpeg's first video frame when the parser found none it could use. */
async function inProcessCoverBytes(absolutePath: string, metadata: IAudioMetadata): Promise<Buffer | null> {
  const { selectCover, TrackType } = await loadMusicMetadata();
  const cover = selectCover(metadata.common.picture);
  if (cover) {
    if (!cover.data.byteLength || cover.data.byteLength > MAX_EMBEDDED_COVER_BYTES) return null;
    try {
      const bytes = await prepareEmbeddedCover(Buffer.from(cover.data));
      return bytes && bytes.length <= MAX_EMBEDDED_COVER_BYTES ? bytes : null;
    } catch {
      // FFmpeg can recover damaged pictures and formats Sharp cannot read, including BMP.
      return readFirstVideoFrame(absolutePath);
    }
  }
  // An Ogg video stream is a film, not a cover.
  if (metadata.format.container?.toLowerCase().includes('ogg')) return null;
  return metadata.format.trackInfo?.some((track) => track.type === TrackType.video) ? readFirstVideoFrame(absolutePath) : null;
}

async function extractCoverBytes(absolutePath: string, streams: FfprobeStream[]): Promise<Buffer | null> {
  const hasEmbeddedImage = streams.some((s) => s.codec_type === 'video');
  if (!hasEmbeddedImage) return null;
  return readFirstVideoFrame(absolutePath);
}

function readFirstVideoFrame(absolutePath: string): Promise<Buffer | null> {
  return new Promise<Buffer | null>((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;
    const proc = spawn(FFMPEG_PATH, ['-y', '-i', absolutePath, '-map', '0:v', '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      killSignal: 'SIGKILL',
    });

    const finish = (value: Buffer | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    proc.stdout.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_EMBEDDED_COVER_BYTES) {
        proc.kill();
        chunks.length = 0;
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    proc.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        finish(Buffer.concat(chunks, totalBytes));
      } else {
        finish(null);
      }
    });
    proc.on('error', () => finish(null));
  });
}

const CUSTOM_AUDIO_TAGS = new Set([
  'series',
  'series-part',
  'part',
  'series_part',
  'seriespart',
  'show',
  'episode_id',
  'episode_sort',
  'audible_asin',
  'librofm_isbn',
  'publisher',
  'subtitle',
]);
// Match parser source precedence while reading only primary credits, not supplemental artist aliases.
const PERSON_TAG_SOURCES = ['APEv2', 'vorbis', 'ID3v2.4', 'ID3v2.3', 'ID3v2.2', 'iTunes', 'ID3v1'] as const;
const PERSON_TAG_IDS = {
  artist: new Set(['artist', 'tpe1', 'tp1', '©art']),
  albumartist: new Set(['albumartist', 'album_artist', 'album artist', 'tpe2', 'tp2', 'aart']),
};
const SUPPLEMENTARY_PERSON_TAG_IDS = {
  artist: new Set(['artists', 'discogs_artists', 'discogs_artist_name']),
  albumartist: new Set(['albumartists', 'discogs_album_artists']),
};
const DESCRIPTION_TAGS = new Set(['comment', 'description', 'lyrics', 'synopsis']);

/** The parser's tags under the keys ffprobe reports, so both readers share one set of field rules. */
function parsedTags(metadata: IAudioMetadata): Record<string, string> {
  const { common } = metadata;
  const tags: Record<string, string> = Object.create(null) as Record<string, string>;
  // ID3v2.4 maps recording time to date. Other formats must retain the date written by BookOrbit.
  const release = metadata.native['ID3v2.4']?.find(({ id }) => id === 'TDRL')?.value;
  const commonTags = {
    title: common.title,
    album: common.album,
    albumartist: primaryPersonTag(metadata, 'albumartist') ?? common.albumArtist ?? common.albumArtists?.join(';'),
    artist: primaryPersonTag(metadata, 'artist') ?? common.artist ?? common.artists?.join(';'),
    composer: common.composers?.join(';'),
    publisher: (common.publishers ?? common.labels)?.join(';'),
    subtitle: common.subtitles?.join(';'),
    date: [typeof release === 'string' ? release : undefined, common.date, common.year?.toString(), common.releaseDate, common.recordingDate].find(
      (value) => value?.trim(),
    ),
    comment: resolveDescription(
      ...(common.comments ?? [])
        .filter(({ descriptor }) => !descriptor?.trim() || DESCRIPTION_TAGS.has(descriptor.trim().toLowerCase()))
        .map(({ text }) => text),
    ),
    description: resolveDescription(...(common.description ?? [])),
    lyrics: resolveDescription(...(common.lyrics ?? []).map((lyrics) => lyrics.text)),
    synopsis: common.longDescription,
    language: common.language,
    genre: common.genres?.join(';'),
    asin: common.asin,
    show: common.tvShow,
    episode_id: common.tvEpisodeId,
    episode_sort: common.tvEpisode?.toString(),
  };
  for (const [key, value] of Object.entries(commonTags)) {
    if (value !== undefined && value !== null) tags[key] = value;
  }
  // Common tags do not cover application-specific fields such as series and Libro.fm ISBN.
  for (const [source, entries] of Object.entries(metadata.native)) {
    if (source === 'ID3v1') continue;
    for (const { id, value } of entries) {
      if (typeof value !== 'string') continue;
      const key = id.replace(/^mdta:|^TXXX:|^----:[^:]+:/i, '').toLowerCase();
      if (CUSTOM_AUDIO_TAGS.has(key) || tags[key] === undefined) {
        tags[key] = value;
      } else if (key === 'genre') {
        // A tagger can write each genre as its own tag; the list is split and deduplicated later.
        tags[key] = `${tags[key]};${value}`;
      } else if (DESCRIPTION_TAGS.has(key)) {
        tags[key] = resolveDescription(tags[key], value) ?? '';
      }
    }
  }
  return tags;
}

function primaryPersonTag(metadata: IAudioMetadata, field: keyof typeof PERSON_TAG_IDS): string | undefined {
  for (const source of PERSON_TAG_SOURCES) {
    const primary: string[] = [];
    const supplementary: string[] = [];
    for (const { id, value } of metadata.native[source] ?? []) {
      if (typeof value !== 'string' || !value.trim()) continue;
      const key = id.replace(/^mdta:/i, '').toLowerCase();
      if (PERSON_TAG_IDS[field].has(key)) primary.push(value);
      else if (SUPPLEMENTARY_PERSON_TAG_IDS[field].has(key.replace(/^txxx:|^----:[^:]+:/, ''))) supplementary.push(value);
    }
    if (primary.length > 0) return primary.join(';');
    if (supplementary.length > 0) return supplementary.join(';');
  }
  return undefined;
}

function normalizeTags(tags: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]));
}

// Ogg files (Opus, Vorbis) carry their comments on the audio stream and leave the format's own tags
// empty, so a file that reads as untagged here may simply keep its tags one level down. Only audio
// streams count: an attached cover picture carries its own title and comment, which are not the book's.
function addAudioStreamTags(tags: Record<string, string>, streams: FfprobeStream[]): void {
  for (const stream of streams) {
    if (stream.codec_type !== 'audio') continue;
    for (const [key, value] of Object.entries(normalizeTags(stream.tags ?? {}))) {
      if (tagValue(tags, key) === null) tags[key] = value;
    }
  }
}

function tagValue(tags: Record<string, string>, key: string): string | null {
  const value = tags[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function splitArtists(raw: string): string[] {
  return splitTagList(raw, ';/');
}

function splitNarrators(raw: string): string[] {
  return splitTagList(raw, ',;/');
}

function normalizePersonTag(raw: string): string {
  return splitArtists(raw).join(';').toLowerCase();
}

function splitTagList(raw: string | null, separators: string): string[] {
  if (!raw) return [];
  const pattern = new RegExp(`[${escapeCharClass(separators)}]`);
  const seen = new Set<string>();
  const values: string[] = [];
  for (const part of raw.split(pattern)) {
    const value = part.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    values.push(value);
  }
  return values;
}

function escapeCharClass(value: string): string {
  return value.replace(/[\\\]^/-]/g, '\\$&');
}

function parseDurationSeconds(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

// Milliseconds, not the rounded seconds stored per file: chapter offsets accumulate across files,
// so half-second rounding errors would compound down the book.
function parseDurationMs(raw: string | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.round(parsed * 1000) : null;
}

function parseChapterStartMs(raw: string): number | null {
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.round(parsed * 1000) : null;
}

function parseSeriesIndex(raw: string | null): string | null {
  if (!raw) return null;
  return parseSeriesIndexLabel(raw);
}

function resolveDescription(...values: (string | null | undefined)[]): string | null {
  return values.filter((value): value is string => Boolean(value)).sort((a, b) => b.length - a.length)[0] ?? null;
}

function resolveLanguage(tags: Record<string, string>, streams: FfprobeStream[]): string | null {
  const formatLanguage = normalizeLanguageValue(tagValue(tags, 'language'));
  if (formatLanguage) return formatLanguage;
  for (const stream of streams) {
    const streamTags = normalizeTags(stream.tags ?? {});
    const streamLanguage = normalizeLanguageValue(tagValue(streamTags, 'language'));
    if (stream.codec_type === 'audio' && streamLanguage) {
      return streamLanguage;
    }
  }
  return null;
}

async function audioTrackLanguage(format: IFormat): Promise<string | null> {
  const { TrackType } = await loadMusicMetadata();
  for (const track of format.trackInfo ?? []) {
    const language = track.type === TrackType.audio ? normalizeLanguageValue(track.language ?? null) : null;
    if (language) return language;
  }
  return null;
}

function normalizeLanguageValue(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.trim();
  if (!normalized) return null;
  const lower = normalized.toLowerCase();
  return lower === 'und' || lower === 'unknown' ? null : normalized;
}
