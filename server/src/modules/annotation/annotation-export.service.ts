import { Injectable } from '@nestjs/common';

import type { HubAnnotationRow } from './annotation.repository';

export type AnnotationExportFormat = 'md' | 'csv' | 'json';

export interface AnnotationExportResult {
  content: string;
  contentType: string;
  filename: string;
}

// Highlight text keeps whatever whitespace the source file had between paragraphs; indentation after
// "> " would turn a paragraph into a code block.
function paragraphs(text: string): string[] {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

@Injectable()
export class AnnotationExportService {
  export(rows: HubAnnotationRow[], format: AnnotationExportFormat, scopeLabel: string): AnnotationExportResult {
    const stamp = new Date().toISOString().slice(0, 10);
    const safeScope =
      scopeLabel
        .replace(/[^\w-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '') || 'annotations';
    if (format === 'csv') {
      return {
        content: this.toCsv(rows),
        contentType: 'text/csv; charset=utf-8',
        filename: `${safeScope}-annotations-${stamp}.csv`,
      };
    }
    if (format === 'json') {
      return {
        content: this.toJson(rows),
        contentType: 'application/json; charset=utf-8',
        filename: `${safeScope}-annotations-${stamp}.json`,
      };
    }
    return {
      content: this.toMarkdown(rows),
      contentType: 'text/markdown; charset=utf-8',
      filename: `${safeScope}-annotations-${stamp}.md`,
    };
  }

  private toMarkdown(rows: HubAnnotationRow[]): string {
    const lines: string[] = ['# Annotations', ''];
    let currentBookId: number | null = null;
    let currentChapter: string | null = null;
    for (const row of rows) {
      if (row.bookId !== currentBookId) {
        currentBookId = row.bookId;
        currentChapter = null;
        lines.push(`## ${row.bookTitle ?? 'Unknown book'}`, '');
        const author = row.author?.replace(/\s+/g, ' ').trim();
        if (author) lines.push(`*by ${author.replace(/[\\`*_[\]<>~&]/g, '\\$&')}*`, '');
      }
      const chapter = row.chapterTitle ?? null;
      if (chapter !== currentChapter) {
        currentChapter = chapter;
        if (chapter) lines.push(`### ${chapter}`, '');
      }
      const quote = paragraphs(row.text)
        .map((line) => `> ${line}`)
        .join('\n>\n');
      // A note on a comic page has no text of its own, so its page stands in for the quote.
      lines.push(quote || (row.pageno != null ? `Page ${row.pageno}` : ''));
      if (row.note) lines.push('', `Note: ${paragraphs(row.note).join('\n\n')}`);
      lines.push('', `<sub>${row.style}, ${row.color}, ${row.origin}, ${this.highlightedAt(row).toISOString().slice(0, 10)}</sub>`, '');
    }
    return lines.join('\n');
  }

  private toCsv(rows: HubAnnotationRow[]): string {
    const header = [
      'book',
      'chapter',
      'text',
      'note',
      'color',
      'style',
      'origin',
      'page',
      'cfi',
      'xpointer',
      'highlightedAt',
      'createdAt',
      'author',
      'isbn',
    ];
    const escape = (value: string | null): string => {
      const raw = value ?? '';
      return /[",\n\r]/.test(raw) ? `"${raw.replace(/"/g, '""')}"` : raw;
    };
    const lines = [header.join(',')];
    for (const row of rows) {
      lines.push(
        [
          escape(row.bookTitle),
          escape(row.chapterTitle),
          escape(row.text),
          escape(row.note),
          escape(row.color),
          escape(row.style),
          escape(row.origin),
          escape(row.pageno == null ? null : String(row.pageno)),
          escape(row.cfi),
          escape(row.xpointer),
          escape(this.highlightedAt(row).toISOString()),
          escape(row.createdAt.toISOString()),
          escape(row.author),
          escape(row.isbn),
        ].join(','),
      );
    }
    return lines.join('\r\n');
  }

  private toJson(rows: HubAnnotationRow[]): string {
    return JSON.stringify(
      rows.map((row) => ({
        id: row.id,
        bookId: row.bookId,
        bookTitle: row.bookTitle,
        author: row.author,
        chapterTitle: row.chapterTitle,
        text: row.text,
        note: row.note,
        color: row.color,
        style: row.style,
        origin: row.origin,
        page: row.pageno,
        cfi: row.cfi,
        xpointer: row.xpointer,
        highlightedAt: this.highlightedAt(row).toISOString(),
        createdAt: row.createdAt.toISOString(),
        isbn: row.isbn,
      })),
      null,
      2,
    );
  }

  private highlightedAt(row: HubAnnotationRow): Date {
    return row.sourceCreatedAt ?? row.createdAt;
  }
}
