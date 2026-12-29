export const SIDEBAR_SECTION_IDS = ["reading", "browse", "libraries", "smartScopes", "collections"] as const;
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

/** Sections backed by a variable-length entity list, so only these carry a rows-shown cap. */
export const SIDEBAR_CAPPED_SECTION_IDS = ["libraries", "smartScopes", "collections"] as const;
export type SidebarCappedSectionId = (typeof SIDEBAR_CAPPED_SECTION_IDS)[number];

/** How many rows a sidebar entity section renders before the See-all link takes over. */
export const SIDEBAR_CAP_OPTIONS = [5, 8, 12, 20, "all"] as const;
export type SidebarCap = (typeof SIDEBAR_CAP_OPTIONS)[number];

export const SIDEBAR_DEFAULT_CAP: Extract<SidebarCap, number> = 8;

export interface SidebarSectionState {
  open: boolean;
  cap?: SidebarCap;
}

export interface SidebarConfig {
  sections: Record<SidebarSectionId, SidebarSectionState>;
}

/**
 * Which sidebar rows and groups a user hid, and the order they arranged them in. Ids are nav entry
 * ids (`series`, `book-dock`) and group ids (`browse`, `libraries`); ids a client does not know are
 * ignored, and ids missing from an order fall back to their default position.
 */
export interface SidebarLayout {
  hidden: string[];
  /** Movable groups, top to bottom. The top group is pinned and never listed. */
  groupOrder: string[];
  /** Row order inside each nav group, keyed by group id. */
  rowOrder: Record<string, string[]>;
  /** How the pinned top group draws in the expanded sidebar. Layouts saved before this existed read as `list`. */
  primaryStyle: SidebarPrimaryStyle;
  /** How each movable group that offers icons draws in the expanded sidebar. A group left out draws as `list`. */
  groupStyles: Partial<Record<SidebarIconGroupId, SidebarPrimaryStyle>>;
}

export const SIDEBAR_PRIMARY_STYLES = ["list", "icons"] as const;
export type SidebarPrimaryStyle = (typeof SIDEBAR_PRIMARY_STYLES)[number];

/** Movable nav groups that may draw as an icon row. Browse's totals move into each icon's tooltip there. */
export const SIDEBAR_ICON_GROUP_IDS = ["browse", "reading"] as const;
export type SidebarIconGroupId = (typeof SIDEBAR_ICON_GROUP_IDS)[number];

/** Totals behind the sidebar Browse badges, served as one cached payload so the shell needs a single request. */
export interface BrowseCounts {
  authors: number;
  /** Every series, magazines included. */
  series: number;
  /** `series` without the magazines, and the magazines. Absent from servers without `magazines`. */
  bookSeries?: number;
  magazines?: number;
  annotations: number;
  /** Genres with books the viewer can see. Absent from servers that predate genre pages. */
  genres?: number;
}
