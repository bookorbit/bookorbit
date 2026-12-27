import { createReadStream } from 'fs';

import { FB2_ENCODING_PROBE_BYTES, openFb2Decoder } from '../../../common/utils/fb2-encoding.utils';

const READ_CHUNK_BYTES = 256 * 1024;
/** Details and an annotation are a few kilobytes; a description past this is damaged. */
const MAX_HEAD_CHARS = 8 * 1024 * 1024;
/** How far back a "<" may be and still start a tag whose end is in the next chunk. */
const MAX_TAG_CHARS = 4096;

/** Its closing tag or, where that is missing or damaged, the body or image that comes after it. */
const DESCRIPTION_END = /<\/(?:[\w.-]+:)?description\s*>|(?=<(?:[\w.-]+:)?(?:body|binary)[\s>])/;
/** Sections whose text is not markup, by what opens them. */
const VERBATIM_SECTIONS = new Map([
  ['<!--', '-->'],
  ['<![CDATA[', ']]>'],
]);

type Keep = (text: string) => void;
const drop: Keep = () => undefined;

/**
 * An FB2 file read front to back, holding only the piece being looked at. Images sit in the document
 * as text, so a file can be a thousand times the size of the details in it.
 */
export class Fb2Document {
  private pending = '';

  private constructor(private readonly chunks: AsyncIterator<string>) {}

  /** Opens an FB2 file for as long as `use` runs. */
  static async read<T>(absolutePath: string, use: (document: Fb2Document) => Promise<T>): Promise<T> {
    const chunks = decodedChunks(absolutePath);
    try {
      return await use(new Fb2Document(chunks));
    } finally {
      await chunks.return();
    }
  }

  /** The document up to the end of its description. */
  readHead(): Promise<string> {
    return this.collect(DESCRIPTION_END, MAX_HEAD_CHARS).then(({ text, end }) => text + (end ?? ''));
  }

  /** The text up to the next `tag`, and the tag, which is null when the document ends first. Throws past `maxChars`. */
  async collect(tag: RegExp, maxChars: number): Promise<{ text: string; end: string | null }> {
    const parts: string[] = [];
    let length = 0;
    const end = await this.passTo(tag, (text) => {
      length += text.length;
      if (length > maxChars) throw new Error(`FB2 section is longer than ${maxChars} characters`);
      parts.push(text);
    });
    return { text: parts.join(''), end };
  }

  /**
   * Moves past the next match of `tag` and returns it, or null at the end of the document. The match
   * must start with "<"; one inside a comment or CDATA section does not count. `keep` is given
   * everything before it.
   */
  async passTo(tag: RegExp, keep: Keep = drop): Promise<string | null> {
    const next = new RegExp(`<!--|<!\\[CDATA\\[|${tag.source}`);
    for (;;) {
      const match = next.exec(this.pending);
      if (match) {
        this.advance(match.index, keep);
        const verbatimEnd = VERBATIM_SECTIONS.get(match[0]);
        this.advance(match[0].length, verbatimEnd ? keep : drop);
        if (!verbatimEnd) return match[0];
        if (!(await this.passText(verbatimEnd, keep))) return null;
        continue;
      }
      const lastOpen = this.pending.lastIndexOf('<');
      const mayBeCut = lastOpen >= 0 && this.pending.length - lastOpen < MAX_TAG_CHARS;
      this.advance(mayBeCut ? lastOpen : this.pending.length, keep);
      if (!(await this.readMore())) {
        this.advance(this.pending.length, keep);
        return null;
      }
    }
  }

  private async passText(text: string, keep: Keep): Promise<boolean> {
    for (;;) {
      const at = this.pending.indexOf(text);
      if (at >= 0) {
        this.advance(at + text.length, keep);
        return true;
      }
      this.advance(Math.max(0, this.pending.length - text.length + 1), keep);
      if (!(await this.readMore())) {
        this.advance(this.pending.length, keep);
        return false;
      }
    }
  }

  private advance(count: number, keep: Keep): void {
    if (count === 0) return;
    keep(this.pending.slice(0, count));
    this.pending = this.pending.slice(count);
  }

  private async readMore(): Promise<boolean> {
    const next = await this.chunks.next();
    if (next.done) return false;
    this.pending += next.value;
    return true;
  }
}

/** The file's text in the encoding it declares, a chunk at a time. */
async function* decodedChunks(absolutePath: string): AsyncGenerator<string, void, void> {
  let head = Buffer.alloc(0);
  let decoder: ReturnType<typeof openFb2Decoder> | null = null;
  for await (const chunk of createReadStream(absolutePath, { highWaterMark: READ_CHUNK_BYTES }) as AsyncIterable<Buffer>) {
    if (decoder) {
      yield decoder.write(chunk);
      continue;
    }
    head = Buffer.concat([head, chunk]);
    if (head.length < FB2_ENCODING_PROBE_BYTES) continue;
    decoder = openFb2Decoder(head);
    yield decoder.write(head);
  }
  if (!decoder) {
    decoder = openFb2Decoder(head);
    yield decoder.write(head);
  }
  yield decoder.end() ?? '';
}
