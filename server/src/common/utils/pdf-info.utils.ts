/** The names or keywords of a PDF Info entry, which holds them in one string. */
export function splitPdfInfoList(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter(Boolean);
}
