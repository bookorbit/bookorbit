/**
 * Parse a 0-based spine/chapter index from an EPUB CFI.
 * Standard text CFIs look like `epubcfi(/6/14!/4/2/1:0)` where `/6` is the spine
 * and the next even step maps to chapter index `(step/2) - 1`.
 */
export function parseSpineIndexFromCfi(cfi: string | null | undefined): number | null {
  if (!cfi) return null;
  const match = /epubcfi\(\s*\/6\/(\d+)/i.exec(cfi);
  if (!match) return null;
  const step = Number(match[1]);
  if (!Number.isFinite(step) || step < 2 || step % 2 !== 0) return null;
  return step / 2 - 1;
}

/**
 * Rescale reading percentage after chapters were appended.
 * Prefers chapter-relative resume; falls back to chapter-count ratio when no spine index.
 */
export function rescaleProgressPercentage(input: {
  oldPercentage: number | null | undefined;
  spineIndex: number | null;
  oldChapterCount: number | null | undefined;
  newChapterCount: number | null | undefined;
}): number | null {
  const { spineIndex, oldChapterCount, newChapterCount, oldPercentage } = input;
  const newCount = newChapterCount != null && newChapterCount > 0 ? newChapterCount : null;
  if (newCount == null) return oldPercentage ?? null;

  if (spineIndex != null && spineIndex >= 0) {
    const clamped = Math.min(spineIndex, newCount - 1);
    let fraction = 0;
    if (oldChapterCount != null && oldChapterCount > 0 && oldPercentage != null) {
      const chapterSpan = 100 / oldChapterCount;
      const chapterStart = spineIndex * chapterSpan;
      fraction = Math.min(1, Math.max(0, (oldPercentage - chapterStart) / chapterSpan));
    }
    return clampPercent(((clamped + fraction) / newCount) * 100);
  }

  if (oldPercentage == null) return null;
  if (oldChapterCount != null && oldChapterCount > 0 && newCount > oldChapterCount) {
    return clampPercent(oldPercentage * (oldChapterCount / newCount));
  }
  return clampPercent(oldPercentage);
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}
