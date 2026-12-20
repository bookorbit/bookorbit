/**
 * The version of everything a stored or exported print depends on: the folding, both hashes, the
 * window and the landmark spacing. A file cannot be folded again, so a change here means a new
 * version beside the old one, never an edit of it.
 */
export const PRINT_VERSION = 1;

/** Letters one landmark or sketch hash covers: about 12 words. */
export const WINDOW_LETTERS = 60;
/** One landmark for this many letters of the story: about 50 words. */
export const LANDMARK_STEP = 250;
/** How far past its step a landmark may sit when the windows there are not unique, and in what steps it is moved. */
export const LANDMARK_SLACK = 150;
export const LANDMARK_NUDGE = 5;
/** Letters each of a spot's own two hashes covers. */
export const SPOT_LETTERS = 24;
/** The smallest window hashes of a text that make its sketch. */
export const SKETCH_SIZE = 64;

/** Neighbouring landmarks judged together: about 250 words, located when any one of them is found. */
export const STRETCH_LANDMARKS = 5;
/** Fewer landmarks than this say too little about a text to match it. */
export const MIN_LANDMARKS = 60;
/** Located at least this share of the stretches: the same text. */
export const ACCEPT_LOCATED = 0.95;
/** Located less than this: another text. In between, a person decides. */
export const ASK_LOCATED = 0.88;
/** Less of the target's story than this inside the matched part: a box set. */
export const MIN_COVERS = 0.75;
/**
 * A run of missing stretches this long is a missing chapter and is always asked about: 3% of the
 * book, but never fewer than 3 stretches nor more than 12 (about 750 and 3,000 words).
 */
export const ASK_GAP_SHARE = 0.03;
export const ASK_GAP_MIN = 3;
export const ASK_GAP_MAX = 12;

/** Landmarks missing in a row before a spot among them belongs to text the target does not have. */
export const LOST_GAP_LANDMARKS = 12;
/** A spot's own hash is only looked for between landmarks this close together, in letters. */
export const SPOT_SEARCH_LETTERS = 60_000;
/** The most words a quote has, as in a guide that was built here. */
export const QUOTE_WORDS = 12;
/** Landmarks apart that two found ones may be for equal distances to prove the text between them is the same. */
export const EXACT_LANDMARKS = 3;

/** Share of a sketch two texts must have in common to be worth comparing, and how many texts are. */
export const SKETCH_MIN_SHARE = 0.15;
/** The same as a number of hashes. */
export const SKETCH_MIN_SHARED = Math.ceil(SKETCH_SIZE * SKETCH_MIN_SHARE);
export const SKETCH_CANDIDATES = 5;
