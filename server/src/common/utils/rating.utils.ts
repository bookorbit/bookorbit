export function ratingColumns(value: number | null): { rating: number | null; ratingExact: number | null } {
  return {
    rating: value === null ? null : Math.round(value),
    ratingExact: value === null || Number.isInteger(value) ? null : value,
  };
}
