import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { IntlMessageFormat } from 'intl-messageformat';
import { DEFAULT_LOCALE, isIcuPluralMessage, type Locale } from '@bookorbit/types';

import { localesDirectory } from './server-text';

type MessageTree = { [key: string]: string | MessageTree };
type MessageParams = Record<string, string | number>;

/**
 * The parts of the web's catalogs that whole sentences written by the server are made of. Only
 * these stay in memory: a catalog is ten times as large.
 */
const BRANCHES = ['notificationChannels', 'notifications', 'bookRequests.mediaKind', 'jobsArea.types.bulk-run', 'serverText.achievements'] as const;

/**
 * Sentences in one language, worded from the web's own catalogs the way the web words them: ICU
 * for a message with a plural, `{name}` for the rest, and English for one that is not translated.
 * For what the server sends out itself, such as notification channels. `serverText` is for text a
 * client shows as it stands.
 */
export interface ServerMessages {
  t: (key: string, params?: MessageParams) => string;
  has: (key: string) => boolean;
  /** "A, B and C" */
  list: (values: string[]) => string;
}

type Format = (params: MessageParams) => string;

class Catalog {
  private readonly tree: MessageTree;
  private readonly formats = new Map<string, Format | null>();

  constructor(private readonly locale: Locale) {
    this.tree = readBranches(locale);
  }

  /** Null for a message this language does not have. */
  find(key: string): Format | null {
    const known = this.formats.get(key);
    if (known !== undefined) return known;
    const message = lookup(this.tree, key);
    const format = message === null ? null : compile(message, this.locale);
    // Keys can be made of stored values, so one that is not there must not stay in memory.
    if (format) this.formats.set(key, format);
    return format;
  }
}

const catalogs = new Map<Locale, Catalog>();

function catalogOf(locale: Locale): Catalog {
  let catalog = catalogs.get(locale);
  if (!catalog) {
    catalog = new Catalog(locale);
    catalogs.set(locale, catalog);
  }
  return catalog;
}

export function serverMessages(locale: Locale): ServerMessages {
  const own = catalogOf(locale);
  const english = catalogOf(DEFAULT_LOCALE);
  return {
    t: (key, params = {}) => {
      for (const catalog of [own, english]) {
        try {
          const text = catalog.find(key)?.(params);
          if (text !== undefined) return text;
        } catch {
          // A translation that names a value there is none for. English follows.
        }
      }
      return key;
    },
    has: (key) => (own.find(key) ?? english.find(key)) !== null,
    list: (values) => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(values),
  };
}

/** Forgets the loaded catalogs, for tests. */
export function resetServerMessages(): void {
  catalogs.clear();
}

function readBranches(locale: Locale): MessageTree {
  const directory = localesDirectory();
  const file = directory ? join(directory, `${locale}.json`) : null;
  if (!file || !existsSync(file)) return {};
  let messages: MessageTree;
  try {
    messages = JSON.parse(readFileSync(file, 'utf8')) as MessageTree;
  } catch {
    return {};
  }
  const kept: MessageTree = {};
  for (const branch of BRANCHES) {
    const path = branch.split('.');
    let from: string | MessageTree | undefined = messages;
    for (const part of path) from = typeof from === 'object' ? from[part] : undefined;
    if (typeof from !== 'object') continue;
    let to = kept;
    for (const part of path.slice(0, -1)) to = (to[part] ??= {}) as MessageTree;
    to[path[path.length - 1]] = from;
  }
  return kept;
}

function lookup(tree: MessageTree, key: string): string | null {
  let node: string | MessageTree | undefined = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || !Object.hasOwn(node, part)) return null;
    node = node[part];
  }
  return typeof node === 'string' && node.trim().length > 0 ? node : null;
}

function compile(message: string, locale: Locale): Format {
  if (!isIcuPluralMessage(message)) return (params) => interpolate(message, params);
  const formatter = new IntlMessageFormat(message, locale);
  return (params) => {
    const text = formatter.format(params);
    return Array.isArray(text) ? text.join('') : String(text);
  };
}

/** `{name}` and the quoted `{'@'}`, as vue-i18n reads them. One pass, so a value is never read as a message. */
function interpolate(message: string, params: MessageParams): string {
  return message.replace(/\{\s*(?:'([^']*)'|([\w-]+))\s*\}/g, (_, literal: string | undefined, name: string) =>
    literal === undefined ? String(params[name] ?? '') : literal,
  );
}
