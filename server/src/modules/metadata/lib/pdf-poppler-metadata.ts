import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const PDFINFO_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
/** Long enough for a damaged file on a slow share, whose objects poppler has to go looking for. */
const PDFINFO_TIMEOUT_MS = 60_000;

const TEXT_LABELS = ['Title', 'Subject', 'Keywords', 'Author', 'Creator', 'Producer'];
/** What `pdfinfo` can print straight after the document's own texts. */
const LABELS_AFTER_TEXTS = ['CreationDate', 'ModDate', 'Custom Metadata', 'Metadata Stream', 'Tagged', 'Pages'];
/** `pdfinfo` starts every value in this column. */
const VALUE_COLUMN = 17;

/** What a PDF says about itself, before any of it is interpreted. */
export interface PdfSourceMetadata {
  title: string | null;
  author: string | null;
  subject: string | null;
  keywords: string | null;
  creator: string | null;
  producer: string | null;
  pageCount: number | null;
  xmpXml: string | null;
}

function clean(value: string | undefined): string | null {
  if (!value) return null;
  const s = value.trim();
  return s.length > 0 ? s : null;
}

/** The label `pdfinfo` printed at the start of a line. A line of a document's own text rarely lines up the same way. */
function lineLabel(line: string): string | undefined {
  return [...TEXT_LABELS, ...LABELS_AFTER_TEXTS].find((label) => line.startsWith(`${label}:`.padEnd(VALUE_COLUMN)) || line.trimEnd() === `${label}:`);
}

/**
 * Reads the fields out of `pdfinfo`'s output. A text may run over several lines, and a PDF/X or PDF/A
 * file is followed by an indented block about the standard, which has a title of its own.
 */
export function parsePdfInfoOutput(output: string): Omit<PdfSourceMetadata, 'xmpXml'> {
  const texts = new Map<string, string>();
  let pages = '';
  let openText: string | null = null;
  for (const line of output.split('\n')) {
    const label = lineLabel(line);
    const value = line.slice(VALUE_COLUMN);
    if (label === 'Pages') pages = value;
    if (label && !texts.has(label)) {
      openText = TEXT_LABELS.includes(label) ? label : null;
      if (openText) texts.set(openText, value);
    } else if (openText) {
      texts.set(openText, `${texts.get(openText)}\n${line}`);
    }
  }

  const pageCountRaw = clean(pages);
  const pageCount = pageCountRaw ? Number.parseInt(pageCountRaw, 10) : Number.NaN;

  return {
    title: clean(texts.get('Title')),
    author: clean(texts.get('Author')),
    subject: clean(texts.get('Subject')),
    keywords: clean(texts.get('Keywords')),
    creator: clean(texts.get('Creator')),
    producer: clean(texts.get('Producer')),
    pageCount: Number.isFinite(pageCount) ? pageCount : null,
  };
}

function cleanXmp(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.includes('<rdf:RDF') || trimmed.includes('<x:xmpmeta') ? trimmed : null;
}

async function runPdfInfo(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('pdfinfo', args, { maxBuffer: PDFINFO_MAX_BUFFER_BYTES, timeout: PDFINFO_TIMEOUT_MS });
  return stdout;
}

/** Whether poppler gave up on a file because it takes a password to open. */
export function needsPdfPassword(error: unknown): boolean {
  const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? error.stderr : null;
  return typeof stderr === 'string' && stderr.includes('Incorrect password');
}

/** Reads a PDF's details with poppler, which looks only at the parts of the file it needs and can read an encrypted one. */
export async function extractPopplerPdfMetadata(absolutePath: string): Promise<PdfSourceMetadata> {
  const [infoResult, xmpResult] = await Promise.allSettled([runPdfInfo(['-enc', 'UTF-8', absolutePath]), runPdfInfo(['-meta', absolutePath])]);

  if (infoResult.status === 'rejected' && xmpResult.status === 'rejected') {
    throw infoResult.reason instanceof Error ? infoResult.reason : new Error(String(infoResult.reason));
  }

  const info = infoResult.status === 'fulfilled' ? parsePdfInfoOutput(infoResult.value) : parsePdfInfoOutput('');
  const xmpXml = xmpResult.status === 'fulfilled' ? cleanXmp(xmpResult.value) : null;

  return {
    ...info,
    xmpXml,
  };
}
