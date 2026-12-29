export const TIMELINE_LINK =
  'inline-flex items-center gap-1 rounded-sm text-[12.5px] font-semibold whitespace-nowrap text-foreground underline-offset-[3px] hover:text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring max-md:min-h-8 @xl:text-[11.5px]'

export const TIMELINE_ICON_BUTTON =
  'grid size-8 shrink-0 place-items-center rounded-md text-foreground hover:bg-muted hover:text-primary focus-visible:outline-2 focus-visible:outline-ring @xl:size-[26px]'

/** Day shading, from nothing to an hour and a half or more. */
export const SHADE_CLASSES = [
  'bg-[color-mix(in_oklab,var(--muted-foreground)_17%,var(--card))]',
  'bg-[color-mix(in_oklch,var(--primary)_30%,var(--card))]',
  'bg-[color-mix(in_oklch,var(--primary)_52%,var(--card))]',
  'bg-[color-mix(in_oklch,var(--primary)_76%,var(--card))]',
  'bg-primary',
] as const
