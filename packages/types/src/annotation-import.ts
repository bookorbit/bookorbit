/**
 * Importing highlights from a file. The server reads the file and names the book each one belongs to;
 * the client then checks and imports one book at a time. Nothing is kept between requests, and an
 * import only adds what the book does not hold yet, so running the same file again is always safe.
 */

export const ANNOTATION_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Highlights one file may hold. */
export const ANNOTATION_IMPORT_MAX_ROWS = 20_000;
/** Highlights one book may hold in a file, and the most one check or import request takes. */
export const ANNOTATION_IMPORT_MAX_BOOK_ROWS = 5_000;
/** Longer text and notes are cut here. */
export const ANNOTATION_IMPORT_MAX_TEXT_LENGTH = 50_000;

/** The columns an import reads, named as the CSV export names them. Only `book` and `text` are required. */
export const ANNOTATION_IMPORT_COLUMNS = ["book", "author", "isbn", "chapter", "text", "note", "color", "style", "cfi", "highlightedAt"] as const;
export type AnnotationImportColumn = (typeof ANNOTATION_IMPORT_COLUMNS)[number];

/** `errorCode` on a 400 for a file that cannot be read as an import. */
export const ANNOTATION_IMPORT_ERROR_CODES = {
  unreadable: "ANNOTATION_IMPORT_UNREADABLE",
  missingColumns: "ANNOTATION_IMPORT_MISSING_COLUMNS",
  empty: "ANNOTATION_IMPORT_EMPTY",
  tooManyRows: "ANNOTATION_IMPORT_TOO_MANY_ROWS",
} as const;

export interface AnnotationImportRow {
  text: string;
  note: string | null;
  /** A `#RRGGBB` color. Null when the file names none this app knows. */
  color: string | null;
  style: string | null;
  chapter: string | null;
  /** The place a BookOrbit export recorded. Used only when the book's text there is the same. */
  cfi: string | null;
  highlightedAt: string | null;
}

/** A book the reader can open that a book in the file may be. */
export interface AnnotationImportCandidate {
  bookId: number;
  title: string | null;
  author: string | null;
  year: number | null;
  /** The file highlights are placed in: an EPUB or KEPUB when the book has one, else its main file. Null when it has no file. */
  format: string | null;
}

/** `several`: more than one book fits equally well, so the reader picks. `none`: nothing fits. */
export type AnnotationImportMatch = "isbn" | "title" | "several" | "none";

export interface AnnotationImportBook {
  title: string;
  author: string | null;
  isbn: string | null;
  match: AnnotationImportMatch;
  /** The matched book alone for `isbn` and `title`, every equal fit for `several`, empty for `none`. */
  candidates: AnnotationImportCandidate[];
  rows: AnnotationImportRow[];
}

export interface AnnotationImportFile {
  /** Rows left out because they name no book or hold no text. */
  skippedRows: number;
  books: AnnotationImportBook[];
}

export interface AnnotationImportBookSearchResponse {
  items: AnnotationImportCandidate[];
}

export interface AnnotationImportCheckRequest {
  bookId: number;
  rows: Pick<AnnotationImportRow, "text" | "cfi">[];
}

/** What importing these rows into the book would do. `added`, `present` and `deleted` sum to the rows sent. */
export interface AnnotationImportCheck {
  bookId: number;
  format: string | null;
  /** The book has an EPUB or KEPUB file whose text can be searched for a highlight's place. */
  searchable: boolean;
  /** Not in the book yet. */
  added: number;
  /** Already in the book. */
  present: number;
  /** In the book's trash. Left there unless the import asks for them back. */
  deleted: number;
  /** How many of `added` have a place in the text. */
  addedPlaced: number;
  /** How many of `deleted` have a place in the text. */
  deletedPlaced: number;
}

export interface AnnotationImportRequest {
  bookId: number;
  rows: AnnotationImportRow[];
  /** Brings highlights back from the trash that the file also holds. Off unless set. */
  restoreDeleted?: boolean;
}

export interface AnnotationImportResult {
  bookId: number;
  added: number;
  restored: number;
  /** Left as they are: already in the book, or in its trash and not asked back. */
  unchanged: number;
  /** How many of `added` and `restored` have no place in the text. */
  unplaced: number;
}
