/**
 * Small Markdown / YAML helpers for generating Obsidian-friendly notes.
 * No external dependencies: frontmatter is written by hand (JSON string quoting
 * is valid YAML for scalars) and tables are assembled manually.
 */

export type Scalar = string | number | boolean | null | undefined;
export type ScalarList = Scalar[];
export type FmValue = Scalar | ScalarList;

const YAML_NEEDS_QUOTING = /[:#\[\]{}&*!|>'"%@`,]|^\s|\s$|^[\d-]/;
const YAML_IMPLICIT_SCALARS = /^(true|false|null|~|yes|no|on|off)$/i;

/** Quote/escape a scalar for a single-line YAML value. */
function yamlString(value: string): string {
  const needsQuoting = value === '' || YAML_IMPLICIT_SCALARS.test(value) || /[\r\n]/.test(value) || YAML_NEEDS_QUOTING.test(value);
  if (!needsQuoting) return value;
  return JSON.stringify(value);
}

export function yamlValue(value: FmValue): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    // Short arrays render as flow lists only when every item survives quoting
    // unchanged. A title like "1984" or "A, B" must not become a number or two
    // list items, so those fall back to a block list.
    if (value.every((v) => typeof v === 'string' && yamlString(v) === v)) {
      return `[${value.join(', ')}]`;
    }
    return value.map((v) => `  - ${yamlValue(v)}`).join('\n');
  }
  if (typeof value === 'string') return yamlString(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null || value === undefined) return 'null';
  return String(value);
}

/** Build a YAML frontmatter block (with surrounding --- fences). */
export function frontmatter(record: Record<string, FmValue>): string {
  const lines = Object.entries(record).map(([key, value]) => {
    const rendered = yamlValue(value);
    return rendered.includes('\n') ? `${key}:\n${rendered}` : `${key}: ${rendered}`;
  });
  return `---\n${lines.join('\n')}\n---\n`;
}

export function escapeTableCell(value: string | number): string {
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

export function mdTable(headers: string[], rows: (string | number)[][]): string {
  const head = `| ${headers.map(escapeTableCell).join(' | ')} |`;
  const sep = `| ${headers.map(() => '---').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.map(escapeTableCell).join(' | ')} |`);
  return [head, sep, ...body].join('\n');
}

/** Make a vault-safe filename-slug from a book title (ASCII, max 80 chars, trim). */
export function slugifyTitle(title: string): string {
  const cleaned = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'book';
}
