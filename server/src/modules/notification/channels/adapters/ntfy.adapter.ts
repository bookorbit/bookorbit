import { Injectable } from '@nestjs/common';
import { CHANNEL_LIMITS, NTFY_TOPIC_PATTERN, isProblemSeverity, type ChannelDestinationInput, type ChannelDestinationView } from '@bookorbit/types';

import {
  invalid,
  secretRequired,
  type ChannelAdapter,
  type ChannelDestination,
  type ChannelSharing,
  type ConfiguredDestination,
  type OutgoingMessage,
  type SavedDestination,
  type SendResult,
  type SendTarget,
  type TypedAddress,
} from '../channel-adapter';
import { sameHost, serverAddress } from '../channel-address';
import { CHANNEL_PICTURE_TIMEOUT_MS, ChannelHttp, answerJson, answerResult, type ChannelAnswer } from '../channel-http';
import { cutToBytes } from '../channel-text';

/** Above it ntfy turns the text into an attached file. */
const MESSAGE_BYTES = 4096;
const TITLE_BYTES = 1024;
/** "high": the phone makes a sound even when the topic is quiet by default. */
const PROBLEM_PRIORITY = 4;
/** "attachments not allowed": the server has no place for files. */
const NO_ATTACHMENTS_CODE = 40014;
const TOKEN = /^[\x21-\x7e]+$/;

export interface NtfyConfig {
  server: string;
  topic: string;
  /** Set once the server said that it takes none. Saving the channel again forgets it. */
  pictures?: false;
}

export interface NtfySecrets {
  token?: string;
}

/** A reader's own half of a channel on a shared server. */
export type NtfyPart = Pick<NtfyConfig, 'topic'>;

type Saved = SavedDestination<NtfyConfig, NtfySecrets>;

interface NtfyMessage {
  title: string;
  message: string;
  click?: string;
  actions?: { action: 'view'; label: string; url: string; clear: true }[];
  priority?: number;
}

const ntfySharing: ChannelSharing<NtfyConfig, NtfySecrets, NtfyPart, Record<string, never>> = {
  readerConfig({ server }, open) {
    // Their phones have to subscribe somewhere, and the address above is not for their eyes.
    if (!server && open) throw invalid('readerConfig.server', 'The address readers use in the ntfy app is missing');
    return server ? { server: serverAddress(server, 'readerConfig.server') } : {};
  },

  configure({ ntfy: input }, saved) {
    // Not dropped in silence: whoever sends one believes that it counts.
    if (input?.server !== undefined) throw invalid('server', 'The server is the one of the shared channel');
    if (input?.token !== undefined) throw invalid('token', 'The token is the one of the shared channel');
    const topic = topicName(input?.topic ?? saved?.config.topic);
    return { config: { topic }, secrets: {}, changed: topic !== saved?.config.topic };
  },

  view: ({ config: { topic } }) => ({ ntfy: { topic } }),

  join: ({ config, secrets }, own) => ({ config: { ...config, topic: own.config.topic }, secrets }),

  // By name only: one server can be saved with http and with https, or with and without a port.
  takenField: ({ config: { server, topic } }, others) =>
    others.some(({ config: other }) => other.topic === topic && sameHost(other.server, server)) ? 'topic' : null,
};

@Injectable()
export class NtfyAdapter implements ChannelAdapter<NtfyConfig, NtfySecrets> {
  readonly service = 'ntfy';
  readonly groups = true;
  readonly sharing = ntfySharing;

  constructor(private readonly http: ChannelHttp) {}

  configure({ ntfy: input }: ChannelDestinationInput, saved: Saved | null): ConfiguredDestination<NtfyConfig, NtfySecrets> {
    if (!input && !saved) throw invalid('ntfy', 'The settings for ntfy are missing');
    const server = input?.server === undefined && saved ? saved.config.server : serverAddress(input?.server, 'server');
    const topic = topicName(input?.topic ?? saved?.config.topic);

    const before = saved?.secrets?.token;
    const movedAway = before !== undefined && server !== saved?.config.server;
    if (input?.token === undefined && (movedAway || saved?.secrets === null)) throw secretRequired('token');
    const token = input?.token === undefined ? before : input.token?.trim() || undefined;
    if (token !== undefined && (!TOKEN.test(token) || token.length > CHANNEL_LIMITS.tokenLength)) throw invalid('token', 'The token is not valid');

    return {
      config: { server, topic },
      secrets: token === undefined ? {} : { token },
      changed: !saved?.secrets || server !== saved.config.server || topic !== saved.config.topic || token !== before,
    };
  }

  view({ config: { server, topic }, secrets }: Saved): ChannelDestinationView {
    return { ntfy: { server, topic, hasSecret: secrets?.token !== undefined } };
  }

  host({ server }: NtfyConfig): string {
    return new URL(server).host;
  }

  address({ config }: ChannelDestination<NtfyConfig, NtfySecrets>): TypedAddress {
    return { field: 'server', url: config.server };
  }

  withoutLearned({ server, topic }: NtfyConfig): NtfyConfig {
    return { server, topic };
  }

  wantsPicture({ pictures }: NtfyConfig): boolean {
    return pictures !== false;
  }

  async send(target: SendTarget<NtfyConfig, NtfySecrets>, message: OutgoingMessage, signal: AbortSignal): Promise<SendResult> {
    const content = ntfyMessage(message);
    if (message.picture) {
      const answer = await this.publishWithPicture(target, content, message.picture, signal);
      if (!refusesPictures(answer)) return answerResult(answer);
      const plain = answerResult(await this.publish(target, content, signal));
      return plain.kind === 'delivered' ? { ...plain, config: { ...target.config, pictures: false } } : plain;
    }
    return answerResult(await this.publish(target, content, signal));
  }

  private publish({ config, secrets, allowPrivate }: SendTarget<NtfyConfig, NtfySecrets>, content: NtfyMessage, signal: AbortSignal) {
    return this.http.request(`${config.server}/`, {
      headers: { 'Content-Type': 'application/json', ...authorization(secrets) },
      body: JSON.stringify({ topic: config.topic, ...content }),
      allowPrivate,
      signal,
    });
  }

  /** The picture is the body, so the words go into headers. */
  private publishWithPicture(
    { config, secrets, allowPrivate }: SendTarget<NtfyConfig, NtfySecrets>,
    { title, message, click, actions, priority }: NtfyMessage,
    picture: NonNullable<OutgoingMessage['picture']>,
    signal: AbortSignal,
  ) {
    return this.http.request(`${config.server}/${config.topic}`, {
      method: 'PUT',
      headers: {
        ...authorization(secrets),
        'Content-Type': picture.contentType,
        Filename: picture.fileName,
        Title: encodedHeader(title),
        // How ntfy wants a line break in a header.
        Message: encodedHeader(message.replaceAll('\n', '\\n')),
        ...(click ? { Click: encodedHeader(click) } : {}),
        ...(actions ? { Actions: encodedHeader(JSON.stringify(actions)) } : {}),
        ...(priority ? { Priority: String(priority) } : {}),
      },
      body: picture.bytes,
      allowPrivate,
      timeoutMs: CHANNEL_PICTURE_TIMEOUT_MS,
      signal,
    });
  }
}

function ntfyMessage({ message, link }: OutgoingMessage): NtfyMessage {
  // Without a text ntfy writes "triggered".
  const [title, text] = message.lines.length > 0 ? [message.title, message.lines.join('\n')] : ['BookOrbit', message.title];
  return {
    title: cutToBytes(title, TITLE_BYTES),
    message: cutToBytes(text, MESSAGE_BYTES),
    ...(link ? { click: link, actions: [{ action: 'view', label: message.linkLabel, url: link, clear: true }] } : {}),
    ...(isProblemSeverity(message.severity) ? { priority: PROBLEM_PRIORITY } : {}),
  };
}

const authorization = ({ token }: NtfySecrets): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});

/** RFC 2047. Node refuses most scripts in a header, and sends the letters of others in the wrong encoding. */
const encodedHeader = (value: string): string => `=?UTF-8?B?${Buffer.from(value).toString('base64')}?=`;

function refusesPictures(answer: ChannelAnswer): boolean {
  if ('failure' in answer) return false;
  if (answer.status === 413) return true;
  return answer.status === 400 && answerJson(answer)?.code === NO_ATTACHMENTS_CODE;
}

function topicName(value: string | undefined): string {
  const topic = (value ?? '').trim();
  if (!NTFY_TOPIC_PATTERN.test(topic)) throw invalid('topic', 'A topic has letters, digits, _ and - only, 64 at most');
  return topic;
}
