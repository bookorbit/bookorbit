import { Injectable, Logger } from '@nestjs/common';

import type { TtsVoice, TtsWordTiming } from '@bookorbit/types';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { DEFAULT_TTS_AUDIO_FORMAT } from '../tts-audio-format';
import type { ITtsProvider, ProviderCaptionedSpeech, ProviderSpeech } from './tts-provider.interface';

interface OpenAiSpeechRequest {
  model: string;
  input: string;
  voice: string;
  speed: number;
  response_format: string;
}

/**
 * Kokoro-FastAPI's captioned-speech request. It is not part of the OpenAI audio API, and the route
 * is mounted at the server root rather than under the `/v1` base path the rest of this provider
 * uses, so it is reached from the derived root and its availability is discovered rather than
 * assumed.
 */
interface CaptionedSpeechRequest extends OpenAiSpeechRequest {
  stream: false;
  return_timestamps: true;
}

const CAPTIONED_SPEECH_PATH = '/dev/captioned_speech';
const CAPTIONED_REQUEST_TIMEOUT_MS = 120_000;
/** Plain synthesis is held to the captioned path's limit: a provider that never answers would
 * otherwise hold the request, and the reader waiting on it, for as long as Node lets it. */
const SPEECH_REQUEST_TIMEOUT_MS = 120_000;
/** Listing voices and testing a connection should answer in seconds. */
const DISCOVERY_REQUEST_TIMEOUT_MS = 30_000;
const CAPTIONED_MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
/** How a provider turns down what a request asks for. Each words its reason differently, so only the
 * status is read. */
const REFUSED_REQUEST_STATUSES = new Set([400, 422]);

export interface StaticVoiceConfig {
  id: string;
  name: string;
  shortName: string;
  language: string;
  locale: string;
  gender: string;
}

export interface OpenAiCompatibleConfig {
  providerId: string;
  providerName: string;
  baseUrl: string;
  apiKey: string;
  defaultModel?: string | null;
  staticVoices?: StaticVoiceConfig[] | null;
  supportsVoiceDiscovery?: boolean;
}

interface VoiceMetadata {
  name: string;
  shortName: string;
  language: string;
  locale: string;
  gender: string;
}

const KOKORO_LANGUAGE_METADATA: Record<string, Pick<VoiceMetadata, 'language' | 'locale'>> = {
  a: { language: 'English', locale: 'en-US' },
  b: { language: 'English', locale: 'en-GB' },
  e: { language: 'Spanish', locale: 'es-ES' },
  f: { language: 'French', locale: 'fr-FR' },
  h: { language: 'Hindi', locale: 'hi-IN' },
  i: { language: 'Italian', locale: 'it-IT' },
  j: { language: 'Japanese', locale: 'ja-JP' },
  p: { language: 'Portuguese', locale: 'pt-BR' },
  z: { language: 'Chinese', locale: 'zh-CN' },
};

@Injectable()
export class OpenAiCompatibleProvider implements ITtsProvider {
  private readonly logger = new Logger(OpenAiCompatibleProvider.name);
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly providerId: string;
  private readonly providerName: string;
  private readonly defaultModel: string;
  private readonly staticVoices: StaticVoiceConfig[] | null;
  private readonly supportsVoiceDiscovery: boolean;
  /** Unknown until the endpoint has been tried once, then remembered for this provider instance. */
  private captionedSupported: boolean | null = null;
  /** Formats this provider refused and then served as the default, so they are not asked for again. */
  private readonly refusedFormats = new Set<string>();

  constructor(config: OpenAiCompatibleConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
    this.apiKey = config.apiKey;
    this.providerId = config.providerId;
    this.providerName = config.providerName;
    this.defaultModel = config.defaultModel || 'tts-1';
    this.staticVoices = config.staticVoices ?? null;
    this.supportsVoiceDiscovery = config.supportsVoiceDiscovery ?? true;
  }

  async synthesize(text: string, voiceId: string, speed: number, format: string, signal?: AbortSignal): Promise<ProviderSpeech> {
    const event = 'tts.openai.synthesize';
    const startMs = Date.now();
    this.logger.log(
      `[${event}] [start] providerId=${this.providerId} voiceId=${voiceId} speed=${speed} textLen=${text.length} - openai-compatible tts synthesis started`,
    );
    try {
      const { response, format: sentFormat } = await this.sendInAcceptedFormat(event, format, (asked) =>
        this.postSpeech(`${this.baseUrl}/audio/speech`, this.speechRequest(text, voiceId, speed, asked), SPEECH_REQUEST_TIMEOUT_MS, signal),
      );
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`TTS API error ${response.status}: ${errText.slice(0, 200)}`);
      }
      const arrayBuffer = await response.arrayBuffer();
      const audio = Buffer.from(arrayBuffer);
      this.logger.log(
        `[${event}] [end] providerId=${this.providerId} voiceId=${voiceId} durationMs=${Date.now() - startMs} bytes=${audio.length} format=${sentFormat} - openai-compatible synthesis completed`,
      );
      return { audio, format: sentFormat };
    } catch (err) {
      if (signal?.aborted) {
        this.logger.log(
          `[${event}] [end] providerId=${this.providerId} voiceId=${voiceId} durationMs=${Date.now() - startMs} outcome=cancelled - openai-compatible synthesis cancelled`,
        );
        throw err;
      }
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = err instanceof Error ? sanitizeLogValue(err.message) : 'unknown';
      this.logger.error(
        `[${event}] [fail] providerId=${this.providerId} voiceId=${voiceId} durationMs=${Date.now() - startMs} errorClass=${errorClass} error="${error}" - openai-compatible synthesis failed`,
      );
      throw err;
    }
  }

  async synthesizeCaptioned(text: string, voiceId: string, speed: number, format: string): Promise<ProviderCaptionedSpeech | null> {
    if (this.captionedSupported === false) return null;
    const event = 'tts.openai.synthesize_captioned';
    const startMs = Date.now();
    const url = `${this.captionedRoot()}${CAPTIONED_SPEECH_PATH}`;
    try {
      const { response, format: sentFormat } = await this.sendInAcceptedFormat(event, format, (asked) => {
        const body: CaptionedSpeechRequest = { ...this.speechRequest(text, voiceId, speed, asked), stream: false, return_timestamps: true };
        return this.postSpeech(url, body, CAPTIONED_REQUEST_TIMEOUT_MS);
      });
      // A provider without the endpoint answers 404, and one that exposes the path for another verb
      // answers 405. Either way this provider has no word timings and never will, so it stops asking.
      if (response.status === 404 || response.status === 405) {
        this.captionedSupported = false;
        this.logger.log(
          `[${event}] providerId=${this.providerId} status=${response.status} - provider has no captioned speech endpoint, falling back`,
        );
        return null;
      }
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`Captioned speech API error ${response.status}: ${errText.slice(0, 200)}`);
      }
      const parsed = await this.readCaptionedResponse(response);
      if (!parsed) {
        // The endpoint answered but not in the shape this expects. Treat it as unsupported rather
        // than failing the synthesis, because the caller can still produce audio without timings.
        this.captionedSupported = false;
        this.logger.warn(`[${event}] providerId=${this.providerId} - captioned response was not usable, falling back`);
        return null;
      }
      this.captionedSupported = true;
      this.logger.log(
        `[${event}] [end] providerId=${this.providerId} voiceId=${voiceId} durationMs=${Date.now() - startMs} bytes=${parsed.audio.length} words=${parsed.words.length} - captioned synthesis completed`,
      );
      return { ...parsed, format: sentFormat };
    } catch (err) {
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = err instanceof Error ? sanitizeLogValue(err.message) : 'unknown';
      this.logger.error(
        `[${event}] [fail] providerId=${this.providerId} voiceId=${voiceId} durationMs=${Date.now() - startMs} errorClass=${errorClass} error="${error}" - captioned synthesis failed`,
      );
      throw err;
    }
  }

  /**
   * Sends a speech request in `format`, and again in the default when the provider refuses it: not
   * every provider offers every format. One is remembered as refused only once the default works,
   * since a request refused for anything else fails both ways.
   */
  private async sendInAcceptedFormat(
    event: string,
    format: string,
    send: (format: string) => Promise<Response>,
  ): Promise<{ response: Response; format: string }> {
    const asked = this.refusedFormats.has(format) ? DEFAULT_TTS_AUDIO_FORMAT : format;
    const response = await send(asked);
    if (!REFUSED_REQUEST_STATUSES.has(response.status) || asked === DEFAULT_TTS_AUDIO_FORMAT) return { response, format: asked };
    const errText = await response.text().catch(() => '');
    this.logger.warn(
      `[${event}] providerId=${this.providerId} status=${response.status} format=${asked} error="${sanitizeLogValue(errText.slice(0, 200))}" - provider refused the request, retrying as ${DEFAULT_TTS_AUDIO_FORMAT}`,
    );
    const retried = await send(DEFAULT_TTS_AUDIO_FORMAT);
    if (retried.ok) this.refusedFormats.add(asked);
    return { response: retried, format: DEFAULT_TTS_AUDIO_FORMAT };
  }

  private speechRequest(text: string, voiceId: string, speed: number, format: string): OpenAiSpeechRequest {
    return {
      model: this.defaultModel,
      input: text,
      voice: voiceId,
      speed: Math.min(4.0, Math.max(0.25, speed)),
      response_format: format,
    };
  }

  private postSpeech(url: string, body: OpenAiSpeechRequest, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    return fetch(url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  /**
   * The captioned route lives beside the API base rather than under it, so a `/v1` style suffix is
   * dropped to get back to the server root.
   */
  private captionedRoot(): string {
    return this.baseUrl.replace(/\/v\d+$/, '');
  }

  private async readCaptionedResponse(response: Response): Promise<Omit<ProviderCaptionedSpeech, 'format'> | null> {
    const raw = await response.arrayBuffer();
    if (raw.byteLength > CAPTIONED_MAX_RESPONSE_BYTES) {
      throw new Error(`Captioned speech response exceeded ${CAPTIONED_MAX_RESPONSE_BYTES} bytes`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(raw).toString('utf8'));
    } catch {
      return null;
    }
    if (typeof payload !== 'object' || payload === null) return null;
    const record = payload as Record<string, unknown>;
    const encodedAudio = typeof record.audio === 'string' ? record.audio : '';
    if (!encodedAudio) return null;
    const audio = Buffer.from(encodedAudio, 'base64');
    if (audio.length === 0) return null;
    return { audio, words: this.normalizeWordTimings(record.timestamps) };
  }

  private normalizeWordTimings(value: unknown): TtsWordTiming[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      if (typeof entry !== 'object' || entry === null) return [];
      const record = entry as Record<string, unknown>;
      const word = typeof record.word === 'string' ? record.word : '';
      const startTime = typeof record.start_time === 'number' ? record.start_time : Number.NaN;
      const endTime = typeof record.end_time === 'number' ? record.end_time : Number.NaN;
      if (!word || !Number.isFinite(startTime) || !Number.isFinite(endTime)) return [];
      return { word, startTime: Math.max(0, startTime), endTime: Math.max(0, endTime) };
    });
  }

  async listVoices(): Promise<TtsVoice[]> {
    const event = 'tts.openai.list_voices';
    const startMs = Date.now();
    // A provider that is marked as having no voice-list endpoint is not probed at listing time
    // either, so its curated voices are the whole catalogue and no request is wasted.
    if (!this.supportsVoiceDiscovery) {
      const voices = this.mapStaticVoices();
      this.logger.log(
        `[${event}] [end] providerId=${this.providerId} durationMs=${Date.now() - startMs} count=${voices.length} source=static - voice discovery disabled, using curated voices`,
      );
      return voices;
    }
    this.logger.log(`[${event}] [start] providerId=${this.providerId} - listing voices`);
    try {
      const response = await fetch(`${this.baseUrl}/audio/voices`, {
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(DISCOVERY_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        if (response.status === 404) {
          if (this.staticVoices && this.staticVoices.length > 0) {
            const voices = this.mapStaticVoices();
            this.logger.log(
              `[${event}] [end] providerId=${this.providerId} durationMs=${Date.now() - startMs} count=${voices.length} source=static - using configured static voices`,
            );
            return voices;
          }
          this.logger.warn(`[${event}] provider ${this.providerId} does not expose /audio/voices - returning empty list`);
          return [];
        }
        const errText = await response.text().catch(() => '');
        throw new Error(`Voice list API error ${response.status}: ${errText.slice(0, 200)}`);
      }
      const rawVoices = this.extractVoiceEntries(await response.json());
      const liveVoices = this.mapApiVoices(rawVoices);
      const voices = this.applyCuration(liveVoices);
      this.logger.log(
        `[${event}] [end] providerId=${this.providerId} durationMs=${Date.now() - startMs} count=${voices.length} liveCount=${liveVoices.length} - voices listed`,
      );
      return voices;
    } catch (err) {
      const errorClass = err instanceof Error ? err.constructor.name : 'UnknownError';
      const error = err instanceof Error ? sanitizeLogValue(err.message) : 'unknown';
      if (this.staticVoices && this.staticVoices.length > 0) {
        this.logger.warn(
          `[${event}] providerId=${this.providerId} durationMs=${Date.now() - startMs} errorClass=${errorClass} error="${error}" - voice list fetch failed, using static voices`,
        );
        return this.mapStaticVoices();
      }
      this.logger.error(
        `[${event}] [fail] providerId=${this.providerId} durationMs=${Date.now() - startMs} errorClass=${errorClass} error="${error}" - voice list failed`,
      );
      throw err;
    }
  }

  async testConnection(): Promise<{ connected: boolean; error?: string }> {
    try {
      const response = await fetch(`${this.baseUrl}/models`, {
        headers: this.buildHeaders(),
        signal: AbortSignal.timeout(DISCOVERY_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        // The voice listing is the fallback reachability probe, so it has to hit the network here
        // even for a provider whose curated catalogue would otherwise answer without a request.
        await this.discoverVoicesLive();
      }
      return { connected: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      return { connected: false, error: message };
    }
  }

  async discoverVoicesLive(): Promise<TtsVoice[] | null> {
    const response = await fetch(`${this.baseUrl}/audio/voices`, {
      headers: this.buildHeaders(),
      signal: AbortSignal.timeout(DISCOVERY_REQUEST_TIMEOUT_MS),
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Voice discovery API error ${response.status}: ${errText.slice(0, 200)}`);
    }
    const rawVoices = this.extractVoiceEntries(await response.json());
    return this.mapApiVoices(rawVoices);
  }

  private extractVoiceEntries(data: unknown): unknown[] {
    if (Array.isArray(data)) return data;
    if (typeof data !== 'object' || data === null) return [];
    if ('voices' in data && Array.isArray(data.voices)) return data.voices;
    if (!('data' in data) || !Array.isArray(data.data)) return [];

    for (const group of data.data as unknown[]) {
      if (typeof group !== 'object' || group === null || !('model' in group) || group.model !== this.defaultModel) continue;
      if (!('voices' in group) || !Array.isArray(group.voices)) continue;
      // LocalAI's model-scoped voice entries use the synthesis ID as their name.
      return group.voices.map((voice: unknown) =>
        typeof voice === 'object' && voice !== null ? { ...voice, id: this.readString(voice, 'id') || this.readString(voice, 'name') } : voice,
      );
    }
    return [];
  }

  private mapApiVoices(rawVoices: unknown[]): TtsVoice[] {
    const staticVoicesById = new Map((this.staticVoices ?? []).map((voice) => [voice.id, voice]));
    return rawVoices.flatMap((voice) => {
      const apiVoice = this.normalizeApiVoice(voice);
      if (!apiVoice) return [];
      const id = apiVoice.id;
      if (!id) return [];
      const staticVoice = staticVoicesById.get(id);
      const derivedVoice = this.defaultModel.toLowerCase().includes('kokoro') ? this.getKokoroVoiceMetadata(id) : null;
      // Curation wins over the live listing. An admin who renamed `af_heart` to "Heart" said what
      // readers should see, and Kokoro reports every voice with its id as the name, so trusting the
      // upstream first would throw that away on every listing.
      return {
        id,
        name: staticVoice?.name || apiVoice.name || derivedVoice?.name || id,
        shortName: staticVoice?.shortName || apiVoice.shortName || derivedVoice?.shortName || id,
        language: staticVoice?.language || apiVoice.language || derivedVoice?.language || '',
        locale: staticVoice?.locale || apiVoice.locale || derivedVoice?.locale || '',
        gender: staticVoice?.gender || apiVoice.gender || derivedVoice?.gender || 'Unknown',
        providerId: this.providerId,
        providerName: this.providerName,
      };
    });
  }

  private normalizeApiVoice(voice: unknown): ({ id: string } & Partial<VoiceMetadata>) | null {
    if (typeof voice === 'string') {
      const id = voice.trim();
      return id ? { id } : null;
    }
    if (typeof voice !== 'object' || voice === null) return null;
    const id = this.readString(voice, 'voice_id') || this.readString(voice, 'id');
    if (!id) return null;
    return {
      id,
      name: this.readString(voice, 'display_name') || this.readString(voice, 'name'),
      shortName: this.readString(voice, 'short_name') || this.readString(voice, 'shortName'),
      language: this.readString(voice, 'language'),
      locale: this.readString(voice, 'locale'),
      gender: this.readString(voice, 'gender'),
    };
  }

  private readString(value: object, key: string): string {
    const field = (value as Record<string, unknown>)[key];
    return typeof field === 'string' ? field.trim() : '';
  }

  private getKokoroVoiceMetadata(id: string): VoiceMetadata | null {
    const match = /^([abefhijpz])([fm])_/i.exec(id);
    if (!match) return null;
    const language = KOKORO_LANGUAGE_METADATA[match[1]!.toLowerCase()];
    if (!language) return null;
    const voiceName = id
      .slice(3)
      .replaceAll('_', ' ')
      .replace(/\b\w/g, (character) => character.toUpperCase());
    return {
      name: voiceName || id,
      shortName: id,
      language: language.language,
      locale: language.locale,
      gender: match[2]!.toLowerCase() === 'f' ? 'Female' : 'Male',
    };
  }

  /**
   * Curated voices are an allow-list, not a naming hint. Once an operator has curated this
   * provider, those voices are exactly what users are offered, and everything the provider happens
   * to also serve stays hidden.
   *
   * A curated voice the live endpoint does not report is still offered rather than dropped, because
   * an id can be valid for synthesis without appearing in the listing: Kokoro accepts composite ids
   * such as `af_sky+af_bella`, and a provider may serve voices it does not advertise.
   */
  private applyCuration(liveVoices: TtsVoice[]): TtsVoice[] {
    const curated = this.staticVoices ?? [];
    if (curated.length === 0) return liveVoices;
    const liveById = new Map(liveVoices.map((voice) => [voice.id, voice]));
    return curated.flatMap((voice) => {
      if (!voice.id) return [];
      return liveById.get(voice.id) ?? this.mapStaticVoice(voice);
    });
  }

  private mapStaticVoices(): TtsVoice[] {
    return (this.staticVoices ?? []).map((v) => this.mapStaticVoice(v));
  }

  private mapStaticVoice(v: StaticVoiceConfig): TtsVoice {
    return {
      id: v.id,
      name: v.name,
      shortName: v.shortName,
      language: v.language,
      locale: v.locale,
      gender: v.gender,
      providerId: this.providerId,
      providerName: this.providerName,
    };
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return headers;
  }
}
