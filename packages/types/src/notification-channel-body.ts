import type { ChannelMessage } from "./notification-channel-message";
import { CHANNEL_LIMITS, channelWebhookType, type ChannelFacts, type ChannelMessageEvent } from "./notification-channel";

/** PUBLIC CONTRACT, like the fields of the standard body: names may be added, and none is renamed or taken away. */
export const CHANNEL_BODY_VARIABLES = [
  "title",
  "message",
  "type",
  "book.title",
  "book.author",
  "request.id",
  "request.status",
  "user.name",
  "url",
] as const;
export type ChannelBodyVariable = (typeof CHANNEL_BODY_VARIABLES)[number];
export type ChannelBodyValues = Record<ChannelBodyVariable, string>;

/** What the form starts with. Only variables that say something for every event. */
export const CHANNEL_BODY_EXAMPLE = `{
  "text": "{{title}}\\n{{message}}",
  "link": "{{url}}"
}`;

export interface ChannelBodyFault {
  reason: "empty" | "too_long" | "unknown_variable" | "not_quoted" | "not_json";
  /** Counted from 1, as editors do. */
  line: number;
  column: number;
  /** What stands between the braces, for `unknown_variable` and `not_quoted`. */
  variable?: string;
}

const VARIABLE = /\{\{([^{}]*)\}\}/g;
const VARIABLE_HERE = /\{\{([^{}]*)\}\}/y;
const VARIABLE_NAME_MAX = 40;
const isVariable = (name: string): name is ChannelBodyVariable => (CHANNEL_BODY_VARIABLES as readonly string[]).includes(name);

/** Facts that were left out, because the channel hides them or the event has none, are empty. */
export function channelBodyValues(
  event: ChannelMessageEvent,
  facts: ChannelFacts,
  { message, url }: { message: Pick<ChannelMessage, "title" | "lines">; url: string | null },
): ChannelBodyValues {
  const { request, requestedBy, count, books } = facts;
  // New books come as a list, also when it is only one.
  const book = facts.book ?? (count === 1 ? books?.[0] : undefined);
  return {
    title: message.title,
    message: message.lines.join("\n"),
    type: channelWebhookType(event, facts),
    "book.title": book?.title ?? "",
    "book.author": book?.author ?? "",
    "request.id": request ? String(request.id) : "",
    "request.status": request?.status ?? "",
    "user.name": requestedBy ?? "",
    url: url ?? "",
  };
}

/** The body as it is sent. Every value stands inside a JSON string, and is escaped for one. */
export function fillChannelBody(template: string, values: ChannelBodyValues): string {
  return template.replace(VARIABLE, (_, inside: string) => {
    const name = inside.trim();
    return isVariable(name) ? JSON.stringify(values[name]).slice(1, -1) : "";
  });
}

/**
 * The first thing that is wrong with a body, or null. The text has to be JSON before anything is
 * filled in: then every variable stands inside a string, and no value can break it.
 */
export function findChannelBodyFault(template: string): ChannelBodyFault | null {
  const fault = (reason: ChannelBodyFault["reason"], index: number, variable?: string): ChannelBodyFault => {
    const before = template.slice(0, index).split("\n");
    return { reason, line: before.length, column: before[before.length - 1].length + 1, ...(variable === undefined ? {} : { variable }) };
  };
  if (template.trim() === "") return fault("empty", 0);
  if (template.length > CHANNEL_LIMITS.bodyTemplateLength) return fault("too_long", CHANNEL_LIMITS.bodyTemplateLength);

  for (let index = template.indexOf("{{"); index !== -1; index = template.indexOf("{{", index + 2)) {
    const name = variableAt(template, index);
    if (name !== null && isVariable(name)) continue;
    const typed = name ?? template.slice(index + 2).split(/[{}"\n]/, 1)[0];
    return fault("unknown_variable", index, typed.trim().slice(0, VARIABLE_NAME_MAX));
  }

  const index = jsonFaultAt(template);
  if (index === null) return null;
  const unquoted = variableAt(template, index);
  return unquoted === null ? fault("not_json", index) : fault("not_quoted", index, unquoted);
}

function variableAt(template: string, index: number): string | null {
  VARIABLE_HERE.lastIndex = index;
  return VARIABLE_HERE.exec(template)?.[1].trim() ?? null;
}

const JSON_SPACE = /[ \t\n\r]*/y;
const JSON_STRING = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/y;
const JSON_WORD = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

/** Where a text stops being JSON, or null when it is. `JSON.parse` says that in other words in each browser, and not at all in some. */
function jsonFaultAt(text: string): number | null {
  const open: string[] = [];
  let expected: "value" | "item" | "key" | "firstKey" | "colon" | "next" = "value";
  let at = 0;
  const read = (pattern: RegExp): boolean => {
    pattern.lastIndex = at;
    const found = pattern.test(text);
    if (found) at = pattern.lastIndex;
    return found;
  };

  for (;;) {
    read(JSON_SPACE);
    const sign = text[at];
    if (sign === undefined) return expected === "next" && open.length === 0 ? null : at;
    const closes = open.at(-1) === "{" ? "}" : open.at(-1) === "[" ? "]" : null;

    if (sign === closes && (expected === "next" || expected === "firstKey" || expected === "item")) {
      open.pop();
      expected = "next";
      at += 1;
    } else if (expected === "next") {
      if (sign !== "," || closes === null) return at;
      expected = closes === "}" ? "key" : "value";
      at += 1;
    } else if (expected === "colon") {
      if (sign !== ":") return at;
      expected = "value";
      at += 1;
    } else if (sign === '"') {
      read(JSON_STRING);
      if (text[at] !== '"') return at;
      at += 1;
      expected = expected === "key" || expected === "firstKey" ? "colon" : "next";
    } else if (expected === "key" || expected === "firstKey") {
      return at;
    } else if (sign === "{" || sign === "[") {
      // Two braces in a row are a variable that belongs into a string.
      if (text.startsWith("{{", at)) return at;
      open.push(sign);
      expected = sign === "{" ? "firstKey" : "item";
      at += 1;
    } else if (read(JSON_WORD)) {
      expected = "next";
    } else return at;
  }
}
