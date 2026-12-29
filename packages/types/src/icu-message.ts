const ICU_PLURAL_PATTERN = /\{\s*[\w.-]+\s*,\s*(?:plural|selectordinal)\s*,/;

/**
 * Whether a catalog message has to be compiled as ICU. The rest use plain `{name}` interpolation.
 * The web and the server decide it here, so both read one catalog the same way.
 */
export function isIcuPluralMessage(message: string): boolean {
  return ICU_PLURAL_PATTERN.test(message);
}
