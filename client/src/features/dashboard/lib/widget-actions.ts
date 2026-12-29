const ACTION =
  'inline-flex h-8.5 items-center justify-center gap-1.5 rounded-[9px] border px-3.5 text-[13px] font-semibold whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'

/** The name a card is about. It gives up a size on the smallest phones, where two lines hold too little of it. */
export const WIDGET_BOOK_TITLE =
  'line-clamp-2 shrink-0 text-base leading-[1.2] font-bold tracking-[-0.014em] wrap-anywhere text-foreground @[290px]:text-lg'

/** The buttons inside a widget: what the card is for, and what else it offers. */
export const WIDGET_MAIN_ACTION = `${ACTION} border-transparent bg-primary text-primary-foreground hover:bg-primary/90`
export const WIDGET_ACTION = `${ACTION} border-input bg-background/45 text-foreground hover:bg-muted`
/** An icon in a card's header. It stands taller than the header, whose height it must not change. */
export const WIDGET_ICON_ACTION =
  '-my-1 grid size-7 shrink-0 place-items-center rounded-lg text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset'
